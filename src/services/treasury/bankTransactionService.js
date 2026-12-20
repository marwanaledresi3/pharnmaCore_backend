// services/treasury/bankTransactionService.js
const ApiError = require('../../errors/ApiError');
const BankAccount = require('../../models/BankAccount');
const BankTransaction = require('../../models/BankTransaction');
const JournalEntry = require('../../models/JournalEntry');
const NumberingService = require('../numberingService');
const { assertBalanced, verifyJournalEntry } = require('../journalHelper');
const {
  withTenantTx,
  withTenantRead,
  round2,
  todayDb,
} = require('./treasuryHelper');
const { resolveAccount } = require('../accountResolver');

const DIRECTION_BY_TYPE = {
  receipt: 'in',
  deposit: 'in',
  transfer_in: 'in',
  cheque_collection: 'in',
  bank_interest: 'in',
  payment: 'out',
  withdrawal: 'out',
  transfer_out: 'out',
  cheque_payment: 'out',
  bank_fee: 'out',
};

const list = async (companyId, filters) =>
  withTenantRead(companyId, (client) => BankTransaction.list(companyId, filters, client));

const getById = async (companyId, id) =>
  withTenantRead(companyId, async (client) => {
    const tx = await BankTransaction.findById(client, companyId, id);
    if (!tx) throw new ApiError(404, 'الحركة البنكية غير موجودة');
    return tx;
  });

async function _postTransaction(client, companyId, userId, txId) {
  const lockRes = await client.query(
    `SELECT * FROM bank_account_transactions WHERE id = $1 AND company_id = $2 FOR UPDATE`,
    [txId, companyId]
  );
  if (!lockRes.rowCount) throw new ApiError(404, 'الحركة البنكية غير موجودة');
  const tx = lockRes.rows[0];
  if (tx.status !== 'draft') {
    throw new ApiError(400, `الحركة البنكية في حالة "${tx.status}" ولا يمكن ترحيلها`);
  }

  const { account: bankAcc, currentBalance } = await BankAccount.lockAndGetBalance(
    client,
    companyId,
    tx.bank_account_id
  );

  if (tx.direction === 'out' && currentBalance < Number(tx.amount) - 0.01) {
    throw new ApiError(
      400,
      `الرصيد البنكي غير كافٍ في "${bankAcc.account_name}" (المتاح: ${currentBalance}, المطلوب: ${tx.amount})`
    );
  }

  if (!tx.counter_account_id) {
    throw new ApiError(400, 'الحساب المحاسبي المقابل مطلوب لترحيل الحركة البنكية');
  }

  const chkCounter = await client.query(
    `SELECT id FROM chart_of_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
    [tx.counter_account_id, companyId]
  );
  if (!chkCounter.rowCount) {
    throw new ApiError(400, 'الحساب المحاسبي المقابل غير موجود أو غير نشط');
  }

  const fxRate = Number(tx.exchange_rate ?? 1);
  if (!Number.isFinite(fxRate) || fxRate <= 0) {
    throw new ApiError(400, 'سعر الصرف (exchange_rate) غير صالح');
  }

  const baseAmt = round2(Number(tx.amount) * fxRate);
  const desc = tx.description || `حركة بنكية ${tx.transaction_number}`;

  const lines = tx.direction === 'in'
    ? [
        { account_id: bankAcc.account_id, debit: baseAmt, credit: 0, description: desc },
        { account_id: tx.counter_account_id, debit: 0, credit: baseAmt, description: desc },
      ]
    : [
        { account_id: tx.counter_account_id, debit: baseAmt, credit: 0, description: desc },
        { account_id: bankAcc.account_id, debit: 0, credit: baseAmt, description: desc },
      ];

  assertBalanced(lines, 'في الحركة البنكية');

  const je = await JournalEntry.create(client, companyId, {
    entry_date: tx.transaction_date,
    description: desc,
    source_type: 'bank_transaction',
    source_id: tx.id,
    created_by: userId,
    lines,
  });
  await verifyJournalEntry(client, je.id, 'في الحركة البنكية');
  await JournalEntry.post(client, companyId, je.id, userId);

  await client.query(
    `UPDATE bank_account_transactions
     SET status = 'posted',
         journal_entry_id = $1,
         posted_by = $2,
         posted_at = NOW()
     WHERE id = $3 AND company_id = $4`,
    [je.id, userId, tx.id, companyId]
  );

  return BankTransaction.findById(client, companyId, tx.id);
}

const create = async (companyId, userId, payload) => {
  return withTenantTx(companyId, userId, async (client) => {
    if (payload.idempotency_key) {
      const existing = await client.query(
        `SELECT id FROM bank_account_transactions
         WHERE company_id = $1 AND idempotency_key = $2`,
        [companyId, payload.idempotency_key]
      );
      if (existing.rowCount) {
        return BankTransaction.findById(client, companyId, existing.rows[0].id);
      }
    }

    const { bank_account_id, transaction_type, amount, auto_post = false } = payload;
    if (!bank_account_id || !transaction_type) {
      throw new ApiError(400, 'bank_account_id و transaction_type مطلوبان');
    }

    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new ApiError(400, 'المبلغ يجب أن يكون أكبر من صفر');
    }

    const fxRate = Number(payload.exchange_rate ?? 1);
    if (!Number.isFinite(fxRate) || fxRate <= 0) {
      throw new ApiError(400, 'exchange_rate يجب أن يكون أكبر من صفر');
    }

    const direction = payload.direction || DIRECTION_BY_TYPE[transaction_type];
    if (!['in', 'out'].includes(direction)) {
      throw new ApiError(400, 'direction يجب أن يكون in أو out');
    }

    const baRes = await client.query(
      `SELECT id, currency_id, is_active FROM bank_accounts WHERE id = $1 AND company_id = $2`,
      [bank_account_id, companyId]
    );
    if (!baRes.rowCount) throw new ApiError(404, 'الحساب البنكي غير موجود');
    if (!baRes.rows[0].is_active) throw new ApiError(400, 'الحساب البنكي غير نشط');

    let counterAccountId = payload.counter_account_id || null;
    if (!counterAccountId) {
      if (transaction_type === 'bank_fee') {
        // counterAccountId = await resolveOrEnsureAccount(client, companyId, {
        //   roleKey: 'bank_fees',
        //   code: '5188',
        //   name: 'رسوم وعمولات بنكية',
        //   accountType: 'expense',
        //   parentCode: '5000',
        // });
         counterAccountId = await resolveAccount(client, companyId, 'BANK_FEES_EXPENSE');
      } else if (transaction_type === 'bank_interest') {
        // counterAccountId = await resolveOrEnsureAccount(client, companyId, {
        //   roleKey: 'bank_interest',
        //   code: '4188',
        //   name: 'عوائد وفوائد بنكية',
        //   accountType: 'revenue',
        //   parentCode: '4000',
        // });
        counterAccountId = await resolveAccount(client, companyId, 'BANK_INTEREST_INCOME');
      } else {
        throw new ApiError(400, 'يجب تحديد الحساب المحاسبي المقابل (counter_account_id)');
      }
    }

    const txDate = payload.transaction_date || (await todayDb(client));
    const txNumber = await NumberingService.next(client, companyId, 'bank_transaction', {
      prefix: 'BNK-',
      pad: 5,
    });

    const created = await BankTransaction.create(client, companyId, {
      bank_account_id,
      transaction_number: txNumber,
      transaction_date: txDate,
      value_date: payload.value_date || txDate,
      transaction_type,
      direction,
      amount: amt,
      currency_id: baRes.rows[0].currency_id,
      exchange_rate: fxRate,
      counter_account_id: counterAccountId,
      source_type: payload.source_type || 'manual',
      source_id: payload.source_id || null,
      movement_stage: payload.movement_stage || 'cleared',
      reference_number: payload.reference_number || null,
      status: 'draft',
      description: payload.description || null,
      idempotency_key: payload.idempotency_key || null,
      created_by: userId,
    });

    if (auto_post) {
      return _postTransaction(client, companyId, userId, created.id);
    }

    return BankTransaction.findById(client, companyId, created.id);
  });
};

const post = async (companyId, userId, id) => {
  return withTenantTx(companyId, userId, async (client) => {
    return _postTransaction(client, companyId, userId, id);
  });
};

const cancel = async (companyId, userId, id, reason = null) => {
  return withTenantTx(companyId, userId, async (client) => {
    const lockRes = await client.query(
      `SELECT * FROM bank_account_transactions WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!lockRes.rowCount) throw new ApiError(404, 'الحركة البنكية غير موجودة');
    const tx = lockRes.rows[0];

    if (tx.status === 'cancelled' || tx.movement_stage === 'reversed') {
      throw new ApiError(400, 'الحركة البنكية ملغاة أو معكوسة مسبقاً');
    }

    if (tx.status === 'draft') {
      await client.query(
        `UPDATE bank_account_transactions
         SET status = 'cancelled', cancelled_by = $1, cancelled_at = NOW(), cancel_reason = $2
         WHERE id = $3 AND company_id = $4`,
        [userId, reason, id, companyId]
      );
      return BankTransaction.findById(client, companyId, id);
    }

    const { currentBalance } = await BankAccount.lockAndGetBalance(
      client,
      companyId,
      tx.bank_account_id
    );

    const revDirection = tx.direction === 'in' ? 'out' : 'in';
    if (revDirection === 'out' && currentBalance < Number(tx.amount) - 0.01) {
      throw new ApiError(400, `لا يمكن عكس الإيداع لأن الرصيد المتاح (${currentBalance}) سيصبح سالباً`);
    }

    if (!tx.journal_entry_id) {
      throw new ApiError(409, 'الحركة البنكية المرحّلة لا تملك قيداً محاسبياً مرتبطاً لعكسه');
    }

    const origJe = await JournalEntry.findById(companyId, tx.journal_entry_id, client);
    if (!origJe || !origJe.lines?.length) {
      throw new ApiError(409, 'تعذر العثور على القيد المحاسبي الأصلي للحركة لعكسه');
    }

    const revLines = origJe.lines.map((l) => ({
      account_id: l.account_id,
      debit: Number(l.credit),
      credit: Number(l.debit),
      description: `عكس ${tx.transaction_number} — ${l.description || ''}`,
    }));
    assertBalanced(revLines, 'في عكس الحركة البنكية');

    const today = await todayDb(client);
    const revJe = await JournalEntry.create(client, companyId, {
      entry_date: today,
      description: `عكس حركة بنكية ${tx.transaction_number}${reason ? ` - ${reason}` : ''}`,
      source_type: 'adjustment',
      source_id: tx.id,
      created_by: userId,
      lines: revLines,
    });
    await verifyJournalEntry(client, revJe.id, 'في عكس الحركة البنكية');
    await JournalEntry.post(client, companyId, revJe.id, userId);

    const revNumber = await NumberingService.next(client, companyId, 'bank_transaction', {
      prefix: 'BNK-',
      pad: 5,
    });

    await BankTransaction.create(client, companyId, {
      bank_account_id: tx.bank_account_id,
      transaction_number: revNumber,
      transaction_date: today,
      transaction_type: 'adjustment',
      direction: revDirection,
      amount: tx.amount,
      currency_id: tx.currency_id,
      exchange_rate: tx.exchange_rate,
      counter_account_id: tx.counter_account_id,
      source_type: 'manual',
      source_id: tx.id,
      movement_stage: 'reversed',
      journal_entry_id: revJe.id,
      reversal_of_id: tx.id,
      status: 'posted',
      description: `عكس الحركة ${tx.transaction_number}${reason ? ` - ${reason}` : ''}`,
      created_by: userId,
      posted_by: userId,
    });

    await client.query(
      `UPDATE bank_account_transactions
       SET movement_stage = 'reversed',
           cancelled_by = $1,
           cancelled_at = NOW(),
           cancel_reason = $2
       WHERE id = $3 AND company_id = $4`,
      [userId, reason, id, companyId]
    );

    return BankTransaction.findById(client, companyId, id);
  });
};

module.exports = { list, getById, create, post, cancel };