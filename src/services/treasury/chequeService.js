// services/treasury/chequeService.js
const ApiError = require('../../errors/ApiError');
const BankAccount = require('../../models/BankAccount');
const BankTransaction = require('../../models/BankTransaction');
const Cheque = require('../../models/Cheque');
const JournalEntry = require('../../models/JournalEntry');
const NumberingService = require('../numberingService');
const { assertBalanced, verifyJournalEntry } = require('../journalHelper');
const {
  withTenantTx,
  round2,
  resolveOrEnsureAccount,
  todayDb,
} = require('./treasuryHelper');

const TRANSITIONS = {
  incoming: {
    draft: ['received', 'cancelled'],
    received: ['deposited', 'cancelled'],
    deposited: ['under_collection', 'collected', 'returned'],
    under_collection: ['collected', 'returned'],
  },
  outgoing: {
    draft: ['issued', 'cancelled'],
    issued: ['under_collection', 'collected', 'returned', 'cancelled'],
    under_collection: ['collected', 'returned'],
  },
};

async function resolvePartyAccount(client, companyId, codes, fallbackDef) {
  for (const c of codes) {
    const r = await client.query(
      `SELECT id, is_active FROM chart_of_accounts WHERE company_id = $1 AND code = $2 LIMIT 1`,
      [companyId, c]
    );
    if (r.rowCount) {
      if (!r.rows[0].is_active) throw new ApiError(400, `الحساب المحاسبي ${c} غير نشط`);
      return r.rows[0].id;
    }
  }
  return resolveOrEnsureAccount(client, companyId, fallbackDef);
}

const list = async (companyId, filters) => Cheque.list(companyId, filters);

const getById = async (companyId, id) => {
  const ch = await Cheque.findById(null, companyId, id);
  if (!ch) throw new ApiError(404, 'الشيك غير موجود');
  return ch;
};

const create = async (companyId, userId, payload) => {
  return withTenantTx(companyId, userId, async (client) => {
    const { cheque_type, cheque_number, amount, issue_date, due_date } = payload;
    if (!['incoming', 'outgoing'].includes(cheque_type)) {
      throw new ApiError(400, 'cheque_type يجب أن يكون incoming أو outgoing');
    }
    if (!cheque_number || !String(cheque_number).trim()) {
      throw new ApiError(400, 'رقم الشيك مطلوب');
    }
    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new ApiError(400, 'مبلغ الشيك يجب أن يكون أكبر من صفر');
    }
    if (!issue_date || !due_date || due_date < issue_date) {
      throw new ApiError(400, 'تاريخ الإصدار والاستحقاق مطلوبان ويجب أن يكون الاستحقاق >= الإصدار');
    }

    if (cheque_type === 'outgoing' && !payload.bank_account_id) {
      throw new ApiError(400, 'الحساب البنكي للشركة مطلوب للشيك الصادر');
    }
    if (cheque_type === 'incoming' && (!payload.drawer_bank_name || !String(payload.drawer_bank_name).trim())) {
      throw new ApiError(400, 'اسم البنك المُصدِر لشيك العميل (drawer_bank_name) مطلوب');
    }

    let currencyId = payload.currency_id;
    if (payload.bank_account_id) {
      const ba = await client.query(
        `SELECT id, currency_id, is_active FROM bank_accounts WHERE id = $1 AND company_id = $2`,
        [payload.bank_account_id, companyId]
      );
      if (!ba.rowCount) throw new ApiError(404, 'الحساب البنكي غير موجود');
      if (!ba.rows[0].is_active) throw new ApiError(400, 'الحساب البنكي غير نشط');
      if (!currencyId) currencyId = ba.rows[0].currency_id;
    }
    if (!currencyId) {
      const comp = await client.query(`SELECT currency_id FROM companies WHERE id = $1`, [companyId]);
      currencyId = comp.rows[0]?.currency_id;
    }

    const recordNumber = await NumberingService.next(client, companyId, 'cheque', {
      prefix: 'CHQ-',
      pad: 5,
    });

    let created;
    try {
      created = await Cheque.create(client, companyId, {
        ...payload,
        cheque_record_number: recordNumber,
        cheque_number: String(cheque_number).trim(),
        currency_id: currencyId,
        amount: amt,
        status: 'draft',
        created_by: userId,
      });
    } catch (err) {
      if (err.code === '23505') {
        throw new ApiError(409, 'رقم الشيك مسجل مسبقاً على هذا الحساب البنكي');
      }
      throw err;
    }

    await Cheque.addHistory(client, companyId, {
      cheque_id: created.id,
      from_status: null,
      to_status: 'draft',
      changed_by: userId,
      notes: 'إنشاء الشيك كمسودة',
    });

    return Cheque.findById(client, companyId, created.id);
  });
};

const transition = async (companyId, userId, chequeId, targetStatus, payload = {}) => {
  return withTenantTx(companyId, userId, async (client) => {
    const lock = await client.query(
      `SELECT * FROM cheques WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [chequeId, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'الشيك غير موجود');
    const ch = lock.rows[0];

    const allowedNext = TRANSITIONS[ch.cheque_type]?.[ch.status] || [];
    if (!allowedNext.includes(targetStatus)) {
      throw new ApiError(400, `لا يمكن نقل الشيك من حالة "${ch.status}" إلى "${targetStatus}"`);
    }

    const today = payload.action_date || (await todayDb(client));
    const baseAmt = round2(Number(ch.amount) * Number(ch.exchange_rate || 1));

    const incomingClearingAcc = () => resolveOrEnsureAccount(client, companyId, {
      code: '1118',
      name: 'شيكات واردة برسم التحصيل',
      accountType: 'asset',
      parentCode: '1110',
    });
    const outgoingClearingAcc = () => resolveOrEnsureAccount(client, companyId, {
      code: '2118',
      name: 'أوراق دفع - شيكات صادرة',
      accountType: 'liability',
      parentCode: '2100',
    });

    let bankAccountId = payload.bank_account_id || ch.bank_account_id;
    let jeId = null;
    let bankTxId = null;

    // ─── حالات الشيكات الواردة ──────────────────────────────────────
    if (ch.cheque_type === 'incoming') {
      if (targetStatus === 'received') {
        const clearingId = await incomingClearingAcc();
        const arId = payload.counter_account_id || await resolvePartyAccount(
          client, companyId, ['1120', '112'],
          { code: '1120', name: 'الذمم المدينة (العملاء)', accountType: 'asset', parentCode: '1100' }
        );
        const lines = [
          { account_id: clearingId, debit: baseAmt, credit: 0, description: `استلام شيك وارد ${ch.cheque_number}` },
          { account_id: arId, debit: 0, credit: baseAmt, description: `شيك وارد ${ch.cheque_number}` },
        ];
        assertBalanced(lines, 'في استلام الشيك الوارد');
        const je = await JournalEntry.create(client, companyId, {
          entry_date: today,
          description: `استلام شيك وارد رقم ${ch.cheque_number}`,
          source_type: 'cheque',
          source_id: ch.id,
          created_by: userId,
          lines,
        });
        await verifyJournalEntry(client, je.id, 'في استلام الشيك الوارد');
        await JournalEntry.post(client, companyId, je.id, userId);
        jeId = je.id;
      }

      if (['deposited', 'under_collection', 'collected'].includes(targetStatus) && !bankAccountId) {
        throw new ApiError(400, 'يجب تحديد الحساب البنكي الذي سيودع فيه الشيك');
      }

      if (targetStatus === 'collected') {
        const { account: bankAcc } = await BankAccount.lockAndGetBalance(client, companyId, bankAccountId);
        const clearingId = await incomingClearingAcc();

        const lines = [
          { account_id: bankAcc.account_id, debit: baseAmt, credit: 0, description: `تحصيل شيك ${ch.cheque_number}` },
          { account_id: clearingId, debit: 0, credit: baseAmt, description: `إقفال شيك برسم التحصيل ${ch.cheque_number}` },
        ];
        assertBalanced(lines, 'في تحصيل الشيك الوارد');

        const je = await JournalEntry.create(client, companyId, {
          entry_date: today,
          description: `تحصيل شيك وارد رقم ${ch.cheque_number}`,
          source_type: 'cheque',
          source_id: ch.id,
          created_by: userId,
          lines,
        });
        await verifyJournalEntry(client, je.id, 'في تحصيل الشيك الوارد');
        await JournalEntry.post(client, companyId, je.id, userId);
        jeId = je.id;

        const txNum = await NumberingService.next(client, companyId, 'bank_transaction', {
          prefix: 'BNK-', pad: 5,
        });
        const bat = await BankTransaction.create(client, companyId, {
          bank_account_id: bankAccountId,
          transaction_number: txNum,
          transaction_date: today,
          transaction_type: 'cheque_collection',
          direction: 'in',
          amount: ch.amount,
          currency_id: ch.currency_id,
          exchange_rate: ch.exchange_rate,
          counter_account_id: clearingId,
          source_type: 'cheque',
          source_id: ch.id,
          movement_stage: 'cleared',
          reference_number: ch.cheque_number,
          journal_entry_id: je.id,
          status: 'posted',
          description: `تحصيل شيك وارد رقم ${ch.cheque_number}`,
          created_by: userId,
          posted_by: userId,
        });
        bankTxId = bat.id;
      }

      if (targetStatus === 'returned') {
        const clearingId = await incomingClearingAcc();
        const arId = payload.counter_account_id || await resolvePartyAccount(
          client, companyId, ['1120', '112'],
          { code: '1120', name: 'الذمم المدينة (العملاء)', accountType: 'asset', parentCode: '1100' }
        );
        const lines = [
          { account_id: arId, debit: baseAmt, credit: 0, description: `ارتجاع شيك وارد ${ch.cheque_number}` },
          { account_id: clearingId, debit: 0, credit: baseAmt, description: `إلغاء شيك برسم التحصيل ${ch.cheque_number}` },
        ];
        assertBalanced(lines, 'في ارتجاع الشيك الوارد');
        const je = await JournalEntry.create(client, companyId, {
          entry_date: today,
          description: `ارتجاع شيك وارد رقم ${ch.cheque_number}`,
          source_type: 'cheque',
          source_id: ch.id,
          created_by: userId,
          lines,
        });
        await verifyJournalEntry(client, je.id, 'في ارتجاع الشيك الوارد');
        await JournalEntry.post(client, companyId, je.id, userId);
        jeId = je.id;
      }
    }

    // ─── حالات الشيكات الصادرة ──────────────────────────────────────
    if (ch.cheque_type === 'outgoing') {
      if (targetStatus === 'issued') {
        const clearingId = await outgoingClearingAcc();
        const apId = payload.counter_account_id || await resolvePartyAccount(
          client, companyId, ['2110', '211'],
          { code: '2110', name: 'الذمم الدائنة (الموردون)', accountType: 'liability', parentCode: '2100' }
        );
        const lines = [
          { account_id: apId, debit: baseAmt, credit: 0, description: `إصدار شيك صادر ${ch.cheque_number}` },
          { account_id: clearingId, debit: 0, credit: baseAmt, description: `شيك صادر ${ch.cheque_number}` },
        ];
        assertBalanced(lines, 'في إصدار الشيك الصادر');
        const je = await JournalEntry.create(client, companyId, {
          entry_date: today,
          description: `إصدار شيك صادر رقم ${ch.cheque_number}`,
          source_type: 'cheque',
          source_id: ch.id,
          created_by: userId,
          lines,
        });
        await verifyJournalEntry(client, je.id, 'في إصدار الشيك الصادر');
        await JournalEntry.post(client, companyId, je.id, userId);
        jeId = je.id;
      }

      if (targetStatus === 'collected') {
        const { account: bankAcc, currentBalance } = await BankAccount.lockAndGetBalance(
          client, companyId, bankAccountId
        );
        if (currentBalance < Number(ch.amount) - 0.01) {
          throw new ApiError(
            400,
            `الرصيد البنكي غير كافٍ لصرف الشيك (المتاح: ${currentBalance}, الشيك: ${ch.amount})`
          );
        }

        const clearingId = await outgoingClearingAcc();
        const lines = [
          { account_id: clearingId, debit: baseAmt, credit: 0, description: `صرف شيك صادر ${ch.cheque_number}` },
          { account_id: bankAcc.account_id, debit: 0, credit: baseAmt, description: `صرف شيك ${ch.cheque_number}` },
        ];
        assertBalanced(lines, 'في صرف الشيك الصادر');

        const je = await JournalEntry.create(client, companyId, {
          entry_date: today,
          description: `صرف شيك صادر رقم ${ch.cheque_number}`,
          source_type: 'cheque',
          source_id: ch.id,
          created_by: userId,
          lines,
        });
        await verifyJournalEntry(client, je.id, 'في صرف الشيك الصادر');
        await JournalEntry.post(client, companyId, je.id, userId);
        jeId = je.id;

        const txNum = await NumberingService.next(client, companyId, 'bank_transaction', {
          prefix: 'BNK-', pad: 5,
        });
        const bat = await BankTransaction.create(client, companyId, {
          bank_account_id: bankAccountId,
          transaction_number: txNum,
          transaction_date: today,
          transaction_type: 'cheque_payment',
          direction: 'out',
          amount: ch.amount,
          currency_id: ch.currency_id,
          exchange_rate: ch.exchange_rate,
          counter_account_id: clearingId,
          source_type: 'cheque',
          source_id: ch.id,
          movement_stage: 'cleared',
          reference_number: ch.cheque_number,
          journal_entry_id: je.id,
          status: 'posted',
          description: `صرف شيك صادر رقم ${ch.cheque_number}`,
          created_by: userId,
          posted_by: userId,
        });
        bankTxId = bat.id;
      }

      if (targetStatus === 'returned' || (targetStatus === 'cancelled' && ch.status !== 'draft')) {
        const clearingId = await outgoingClearingAcc();
        const apId = payload.counter_account_id || await resolvePartyAccount(
          client, companyId, ['2110', '211'],
          { code: '2110', name: 'الذمم الدائنة (الموردون)', accountType: 'liability', parentCode: '2100' }
        );
        const lines = [
          { account_id: clearingId, debit: baseAmt, credit: 0, description: `إلغاء/ارتجاع شيك صادر ${ch.cheque_number}` },
          { account_id: apId, debit: 0, credit: baseAmt, description: `إعادة ذمة مورد - شيك ${ch.cheque_number}` },
        ];
        assertBalanced(lines, 'في إلغاء/ارتجاع الشيك الصادر');
        const je = await JournalEntry.create(client, companyId, {
          entry_date: today,
          description: `${targetStatus === 'returned' ? 'ارتجاع' : 'إلغاء'} شيك صادر رقم ${ch.cheque_number}`,
          source_type: 'cheque',
          source_id: ch.id,
          created_by: userId,
          lines,
        });
        await verifyJournalEntry(client, je.id, 'في إلغاء/ارتجاع الشيك الصادر');
        await JournalEntry.post(client, companyId, je.id, userId);
        jeId = je.id;
      }
    }

    await client.query(
      `UPDATE cheques
       SET status = $1,
           bank_account_id     = COALESCE($2, bank_account_id),
           received_date       = CASE WHEN $1 = 'received'  THEN COALESCE(received_date, $3::date) ELSE received_date END,
           deposit_date        = CASE WHEN $1 = 'deposited' THEN COALESCE(deposit_date, $3::date)  ELSE deposit_date END,
           collected_date      = CASE WHEN $1 = 'collected' THEN COALESCE(collected_date, $3::date) ELSE collected_date END,
           returned_date       = CASE WHEN $1 = 'returned'  THEN COALESCE(returned_date, $3::date)  ELSE returned_date END,
           return_reason       = CASE WHEN $1 = 'returned'  THEN COALESCE($4, return_reason)        ELSE return_reason END,
           journal_entry_id    = COALESCE($5, journal_entry_id),
           bank_transaction_id = COALESCE($6, bank_transaction_id)
       WHERE id = $7 AND company_id = $8`,
      [
        targetStatus,
        bankAccountId || null,
        today,
        payload.reason || null,
        jeId,
        bankTxId,
        chequeId,
        companyId,
      ]
    );

    await Cheque.addHistory(client, companyId, {
      cheque_id: chequeId,
      from_status: ch.status,
      to_status: targetStatus,
      changed_by: userId,
      reason: payload.reason || null,
      journal_entry_id: jeId,
      bank_transaction_id: bankTxId,
      notes: payload.notes || null,
    });

    return Cheque.findById(client, companyId, chequeId);
  });
};

module.exports = { list, getById, create, transition };