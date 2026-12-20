// services/cashRegisterService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const CashRegister = require('../models/CashRegister');
const BankAccount = require('../models/BankAccount');
const BankTransaction = require('../models/BankTransaction');
const CashRegisterShift = require('../models/CashRegisterShift');
const JournalEntry = require('../models/JournalEntry');
const NumberingService = require('./numberingService');
const currencyUtil = require('../utils/currency');
const { resolveAccount } = require('./accountResolver');
const {
  round2,
  assertBalanced,
  verifyJournalEntry,
} = require('./journalHelper');
const approvalEngine = require('./approvals/approvalEngineService');

// ═══════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════

async function setAuditContext(client, companyId, userId) {
  await client.query(
    `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
    [String(companyId), userId ? String(userId) : '']
  );
}

async function assertActiveAccount(client, companyId, accountId, label) {
  const r = await client.query(
    `SELECT id, code, name
     FROM chart_of_accounts
     WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
    [accountId, companyId]
  );
  if (!r.rowCount) {
    throw new ApiError(400, `${label}: الحساب المحاسبي غير موجود أو غير نشط`);
  }
  return r.rows[0];
}

async function todayDb(client) {
  const r = await client.query(`SELECT CURRENT_DATE::text AS d`);
  return r.rows[0].d;
}

async function safeRollback(client, transactionStarted, label) {
  if (!transactionStarted) return;
  try {
    await client.query('ROLLBACK');
  } catch (e) {
    console.error(`[cashRegister.${label}] ROLLBACK failed:`, e.message);
  }
}

async function reverseJournal(client, companyId, userId, jeId, description, sourceId) {
  const original = await JournalEntry.findById(companyId, jeId, client);
  if (!original || !Array.isArray(original.lines) || original.lines.length === 0) {
    throw new ApiError(409, 'تعذر العثور على القيد المحاسبي الأصلي لعكسه');
  }

  const reversedLines = original.lines.map((l) => ({
    account_id: l.account_id,
    cost_center_id: l.cost_center_id || null,
    debit: Number(l.credit),
    credit: Number(l.debit),
    description: `${description} — ${l.description || ''}`,
  }));

  assertBalanced(reversedLines, `في ${description}`);

  const reverse = await JournalEntry.create(client, companyId, {
    entry_date: await todayDb(client),
    description,
    source_type: 'adjustment',
    source_id: sourceId,
    created_by: userId,
    lines: reversedLines,
  });

  await verifyJournalEntry(client, reverse.id, `في ${description}`);
  await JournalEntry.post(client, companyId, reverse.id, userId);
  return reverse.id;
}

async function _submitTransferToEngine(client, companyId, userId, transfer) {
  const baseAmt = round2(Number(transfer.amount) * Number(transfer.exchange_rate || 1));
  const outcome = await approvalEngine.submitDocument(
    companyId,
    userId,
    {
      document_type: 'cash_transfer',
      entity_table: 'cash_transfers',
      entity_id: transfer.id,
      document_number: transfer.transfer_number,
      title: `تحويل مالي ${transfer.transfer_number}`,
      amount: baseAmt,
      currency_id: transfer.currency_id,
      metadata: {
        from_cash_register_id: transfer.from_cash_register_id,
        to_cash_register_id: transfer.to_cash_register_id,
        from_bank_account_id: transfer.from_bank_account_id,
        to_bank_account_id: transfer.to_bank_account_id,
      },
    },
    client
  );

  if (outcome.auto_approved) {
    await client.query(
      `UPDATE cash_transfers
       SET status = 'approved', approved_by = $1, approved_at = NOW()
       WHERE id = $2 AND company_id = $3`,
      [userId, transfer.id, companyId]
    );
  }
  return outcome;
}

// ═══════════════════════════════════════════════════════════════
// 1) إنشاء صندوق نقدي جديد (+ قيد افتتاحي إن وُجد رصيد)
// ═══════════════════════════════════════════════════════════════

const createRegister = async (companyId, userId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const created = await CashRegister.create(client, companyId, {
      ...payload,
      created_by: userId,
    });

    const openBal = round2(created.opening_balance || 0);
    if (openBal > 0) {
      let offsetAccountId = payload.opening_offset_account_id || null;
      if (offsetAccountId) {
        await assertActiveAccount(client, companyId, offsetAccountId, 'الحساب المقابل للرصيد الافتتاحي');
      } else {
        offsetAccountId = await resolveAccount(client, companyId, 'RETAINED_EARNINGS');
      }

      const lines = [
        {
          account_id: created.account_id,
          debit: openBal,
          credit: 0,
          description: `رصيد افتتاحي صندوق: ${created.name}`,
        },
        {
          account_id: offsetAccountId,
          debit: 0,
          credit: openBal,
          description: `مقابل رصيد افتتاحي صندوق: ${created.name}`,
        },
      ];
      assertBalanced(lines, 'في الرصيد الافتتاحي للصندوق');

      const je = await JournalEntry.create(client, companyId, {
        entry_date: created.opening_balance_date || (await todayDb(client)),
        description: `رصيد افتتاحي صندوق ${created.name}`,
        source_type: 'cash_register_opening',
        source_id: created.id,
        created_by: userId,
        lines,
      });
      await verifyJournalEntry(client, je.id, 'في الرصيد الافتتاحي للصندوق');
      await JournalEntry.post(client, companyId, je.id, userId);

      await client.query(
        `UPDATE cash_registers SET opening_journal_entry_id = $1 WHERE id = $2 AND company_id = $3`,
        [je.id, created.id, companyId]
      );
    }

    await client.query('COMMIT');
    transactionStarted = false;

    return await CashRegister.findById(null, companyId, created.id);
  } catch (err) {
    await safeRollback(client, transactionStarted, 'createRegister');
    if (err.code === '23505') {
      throw new ApiError(409, 'اسم الصندوق أو رمزه مستخدم مسبقاً في هذه الشركة');
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 2) تحديث صندوق نقدي
// ═══════════════════════════════════════════════════════════════

const updateRegister = async (companyId, userId, id, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    if (payload.is_active === false) {
      const current = await CashRegister.findById(client, companyId, id);
      if (!current) throw new ApiError(404, 'الصندوق غير موجود');
      if (current.is_default) {
        throw new ApiError(400, 'لا يمكن تعطيل الصندوق الافتراضي للشركة قبل تعيين صندوق افتراضي آخر');
      }
      const openShift = await CashRegisterShift.findOpenByRegister(client, companyId, id);
      if (openShift) {
        throw new ApiError(400, 'لا يمكن تعطيل صندوق لديه وردية مفتوحة');
      }
    }

    const updated = await CashRegister.update(client, companyId, id, payload);
    if (!updated) throw new ApiError(404, 'الصندوق غير موجود');

    await client.query('COMMIT');
    transactionStarted = false;

    return await CashRegister.findById(null, companyId, updated.id);
  } catch (err) {
    await safeRollback(client, transactionStarted, 'updateRegister');
    if (err.code === '23505') {
      throw new ApiError(409, 'اسم الصندوق أو رمزه مستخدم مسبقاً في هذه الشركة');
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 3) فتح صندوق موجود برصيد افتتاحي (عند عدم إدخاله أثناء الإنشاء)
// ═══════════════════════════════════════════════════════════════

const openRegisterWithOpeningBalance = async (
  companyId,
  userId,
  registerId,
  openingBalance,
  openingDate = null,
  openingOffsetAccountId = null
) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const register = await CashRegister.findById(client, companyId, registerId);
    if (!register) throw new ApiError(404, 'الصندوق غير موجود');

    if (Number(register.opening_balance || 0) !== 0 || register.opening_journal_entry_id) {
      throw new ApiError(400, 'الصندوق لديه رصيد افتتاحي مسبق');
    }

    const openBal = round2(openingBalance);
    if (!Number.isFinite(openBal) || openBal < 0) {
      throw new ApiError(400, 'الرصيد الافتتاحي يجب أن يكون 0 أو أكبر');
    }

    if (openBal === 0) {
      await client.query('COMMIT');
      transactionStarted = false;
      return register;
    }

    const pDate = openingDate || (await todayDb(client));
    let offsetAccountId = openingOffsetAccountId;
    if (offsetAccountId) {
      await assertActiveAccount(client, companyId, offsetAccountId, 'الحساب المقابل للرصيد الافتتاحي');
    } else {
      offsetAccountId = await resolveAccount(client, companyId, 'RETAINED_EARNINGS');
    }

    const lines = [
      {
        account_id: register.account_id,
        debit: openBal,
        credit: 0,
        description: `رصيد افتتاحي صندوق: ${register.name}`,
      },
      {
        account_id: offsetAccountId,
        debit: 0,
        credit: openBal,
        description: `مقابل رصيد افتتاحي صندوق: ${register.name}`,
      },
    ];
    assertBalanced(lines, 'في الرصيد الافتتاحي للصندوق');

    const je = await JournalEntry.create(client, companyId, {
      entry_date: pDate,
      description: `رصيد افتتاحي لصندوق ${register.name}`,
      source_type: 'cash_register_opening',
      source_id: register.id,
      created_by: userId,
      lines,
    });
    await verifyJournalEntry(client, je.id, 'في الرصيد الافتتاحي للصندوق');
    await JournalEntry.post(client, companyId, je.id, userId);

    await client.query(
      `UPDATE cash_registers
       SET opening_balance = $1, opening_balance_date = $2, opening_journal_entry_id = $3
       WHERE id = $4 AND company_id = $5`,
      [openBal, pDate, je.id, register.id, companyId]
    );

    await client.query('COMMIT');
    transactionStarted = false;
    return await CashRegister.findById(null, companyId, register.id);
  } catch (err) {
    await safeRollback(client, transactionStarted, 'openRegisterWithOpeningBalance');
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 4) إنشاء تحويل مالي (صندوق <-> صندوق | صندوق <-> بنك | بنك <-> بنك)
// ═══════════════════════════════════════════════════════════════

const createTransfer = async (companyId, userId, payload) => {
  const from_cash_register_id = payload.from_cash_register_id || payload.from_register_id || null;
  const to_cash_register_id = payload.to_cash_register_id || payload.to_register_id || null;
  const from_bank_account_id = payload.from_bank_account_id || null;
  const to_bank_account_id = payload.to_bank_account_id || null;

  if (from_cash_register_id && from_bank_account_id) {
    throw new ApiError(400, 'لا يمكن تحديد صندوق وحساب بنكي معاً كمصدر');
  }
  if (to_cash_register_id && to_bank_account_id) {
    throw new ApiError(400, 'لا يمكن تحديد صندوق وحساب بنكي معاً كوجهة');
  }

  const amt = round2(payload.amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new ApiError(400, 'المبلغ يجب أن يكون أكبر من صفر');
  }

  const client = await pool.connect();
  let transactionStarted = false;
  let approvalOutcome = null;
  let createdId = null;

  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    if (payload.idempotency_key) {
      const dup = await client.query(
        `SELECT id FROM cash_transfers WHERE company_id = $1 AND idempotency_key = $2`,
        [companyId, payload.idempotency_key]
      );
      if (dup.rowCount) {
        await client.query('COMMIT');
        transactionStarted = false;
        return CashRegister.findTransferById(null, companyId, dup.rows[0].id);
      }
    }

    const tDate = payload.transfer_date || (await todayDb(client));

    // ─── تحديد الحساب المصدر ───
    let resolvedFromAccountId = payload.from_account_id || null;
    let fromCurrencyId = payload.currency_id || null;

    if (from_cash_register_id) {
      const fromReg = await CashRegister.resolveAccount(client, companyId, {
        cash_register_id: from_cash_register_id,
      });
      resolvedFromAccountId = fromReg.account_id;
      if (!fromCurrencyId) fromCurrencyId = fromReg.currency_id;
    } else if (from_bank_account_id) {
      const { account: fromBank } = await BankAccount.lockAndGetBalance(
        client,
        companyId,
        from_bank_account_id
      );
      resolvedFromAccountId = fromBank.account_id;
      if (!fromCurrencyId) fromCurrencyId = fromBank.currency_id;
    } else if (resolvedFromAccountId) {
      await assertActiveAccount(client, companyId, resolvedFromAccountId, 'الحساب المحوَّل منه');
    } else {
      throw new ApiError(400, 'يجب تحديد الصندوق أو الحساب البنكي المحوَّل منه');
    }

    // ─── تحديد الحساب الوجهة ───
    let resolvedToAccountId = payload.to_account_id || null;
    let toCurrencyId = payload.to_currency_id || null;

    if (to_cash_register_id) {
      const toReg = await CashRegister.resolveAccount(client, companyId, {
        cash_register_id: to_cash_register_id,
      });
      resolvedToAccountId = toReg.account_id;
      if (!toCurrencyId) toCurrencyId = toReg.currency_id;
    } else if (to_bank_account_id) {
      const { account: toBank } = await BankAccount.lockAndGetBalance(
        client,
        companyId,
        to_bank_account_id
      );
      resolvedToAccountId = toBank.account_id;
      if (!toCurrencyId) toCurrencyId = toBank.currency_id;
    } else if (resolvedToAccountId) {
      await assertActiveAccount(client, companyId, resolvedToAccountId, 'الحساب المحوَّل إليه');
    } else {
      throw new ApiError(400, 'يجب تحديد الصندوق أو الحساب البنكي المحوَّل إليه');
    }

    if (resolvedFromAccountId === resolvedToAccountId) {
      throw new ApiError(400, 'لا يمكن التحويل من وإلى نفس الحساب');
    }

    // ─── العملة وسعر الصرف ───
    if (!fromCurrencyId) {
      const compRes = await client.query(`SELECT currency_id FROM companies WHERE id = $1`, [companyId]);
      fromCurrencyId = compRes.rows[0]?.currency_id;
    }
    if (!toCurrencyId) toCurrencyId = fromCurrencyId;

    let exchangeRate = Number(payload.exchange_rate || 0);
    if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
      const ex = await currencyUtil.toBase(companyId, 1, fromCurrencyId, tDate);
      exchangeRate = Number(ex.rate) || 1;
    }

    const toAmount =
      payload.to_amount !== undefined && payload.to_amount !== null
        ? round2(payload.to_amount)
        : amt;

    const inTransitAccountId = await resolveAccount(client, companyId, 'CASH_IN_TRANSIT');

    const transferNumber = await NumberingService.next(client, companyId, 'cash_transfer', {
      prefix: 'CTR-',
      pad: 5,
    });

    const created = await CashRegister.createTransfer(client, companyId, {
      transfer_number: transferNumber,
      transfer_date: tDate,
      from_cash_register_id,
      to_cash_register_id,
      from_bank_account_id,
      to_bank_account_id,
      from_account_id: resolvedFromAccountId,
      to_account_id: resolvedToAccountId,
      currency_id: fromCurrencyId,
      to_currency_id: toCurrencyId,
      exchange_rate: exchangeRate,
      amount: amt,
      to_amount: toAmount,
      in_transit_account_id: inTransitAccountId,
      external_reference: payload.external_reference || null,
      status: 'draft',
      notes: payload.notes || null,
      idempotency_key: payload.idempotency_key || null,
      created_by: userId,
    });
    createdId = created.id;

    if (payload.submit) {
      approvalOutcome = await _submitTransferToEngine(client, companyId, userId, created);
    }

    await client.query('COMMIT');
    transactionStarted = false;
  } catch (err) {
    await safeRollback(client, transactionStarted, 'createTransfer');
    throw err;
  } finally {
    client.release();
  }

  if (approvalOutcome) {
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
  }
  return CashRegister.findTransferById(null, companyId, createdId);
};

// ═══════════════════════════════════════════════════════════════
// 5) إرسال للاعتماد / اعتماد / رفض
// ═══════════════════════════════════════════════════════════════

const submitTransfer = async (companyId, userId, transferId) => {
  const client = await pool.connect();
  let transactionStarted = false;
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const r = await client.query(
      `SELECT * FROM cash_transfers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [transferId, companyId]
    );
    if (!r.rowCount) throw new ApiError(404, 'التحويل غير موجود');
    const tr = r.rows[0];
    if (!['draft', 'returned_for_edit'].includes(tr.status)) {
      throw new ApiError(400, `لا يمكن إرسال تحويل في حالة "${tr.status}"`);
    }

    approvalOutcome = await _submitTransferToEngine(client, companyId, userId, tr);
    await client.query('COMMIT');
    transactionStarted = false;
  } catch (err) {
    await safeRollback(client, transactionStarted, 'submitTransfer');
    throw err;
  } finally {
    client.release();
  }

  await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
  return CashRegister.findTransferById(null, companyId, transferId);
};

const approveTransfer = async (companyId, userId, transferId) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const chk = await client.query(
      `SELECT status, approval_request_id FROM cash_transfers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [transferId, companyId]
    );
    if (!chk.rowCount) throw new ApiError(404, 'التحويل غير موجود');
    if (chk.rows[0].approval_request_id) {
      throw new ApiError(400, 'هذا التحويل مرتبط بمحرك الموافقات المركزي — يجب اعتماده من مركز الموافقات');
    }

    const r = await client.query(
      `UPDATE cash_transfers
       SET status = 'approved', approved_by = $1, approved_at = NOW()
       WHERE id = $2 AND company_id = $3 AND status IN ('draft', 'pending_approval')
       RETURNING id`,
      [userId, transferId, companyId]
    );
    if (!r.rowCount) throw new ApiError(400, 'لا يمكن اعتماد التحويل في حالته الحالية');

    await client.query('COMMIT');
    transactionStarted = false;
    return CashRegister.findTransferById(null, companyId, transferId);
  } catch (err) {
    await safeRollback(client, transactionStarted, 'approveTransfer');
    throw err;
  } finally {
    client.release();
  }
};

const rejectTransfer = async (companyId, userId, transferId, reason) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const chk = await client.query(
      `SELECT approval_request_id FROM cash_transfers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [transferId, companyId]
    );
    if (!chk.rowCount) throw new ApiError(404, 'التحويل غير موجود');
    if (chk.rows[0].approval_request_id) {
      throw new ApiError(400, 'هذا التحويل مرتبط بمحرك الموافقات المركزي — يجب رفضه من مركز الموافقات');
    }

    const r = await client.query(
      `UPDATE cash_transfers
       SET status = 'rejected', rejected_by = $1, rejected_at = NOW(), rejection_reason = $2
       WHERE id = $3 AND company_id = $4 AND status IN ('draft', 'pending_approval', 'approved')
       RETURNING id`,
      [userId, reason || null, transferId, companyId]
    );
    if (!r.rowCount) throw new ApiError(400, 'لا يمكن رفض التحويل في حالته الحالية');

    await client.query('COMMIT');
    transactionStarted = false;
    return CashRegister.findTransferById(null, companyId, transferId);
  } catch (err) {
    await safeRollback(client, transactionStarted, 'rejectTransfer');
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 6) إرسال مبلغ التحويل (approved -> in_transit)
// ═══════════════════════════════════════════════════════════════

const dispatchTransfer = async (companyId, userId, transferId, payload = {}) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const trRes = await client.query(
      `SELECT * FROM cash_transfers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [transferId, companyId]
    );
    if (!trRes.rowCount) throw new ApiError(404, 'التحويل المالي غير موجود');
    const tr = trRes.rows[0];

    if (tr.status !== 'approved') {
      throw new ApiError(400, `يجب اعتماد التحويل أولاً قبل الإرسال (الحالة الحالية: ${tr.status})`);
    }

    // قفل المصدر وفحص عدم الرصيد السالب + الوردية
    let fromShiftId = payload.from_shift_id || tr.from_shift_id || null;
    if (tr.from_cash_register_id) {
      const { register, currentBalance } = await CashRegister.lockAndGetBalance(
        client,
        companyId,
        tr.from_cash_register_id
      );
      if (currentBalance < Number(tr.amount) - 0.01) {
        throw new ApiError(
          400,
          `رصيد الصندوق "${register.name}" غير كافٍ (${currentBalance} < ${tr.amount})`
        );
      }
      if (!fromShiftId) {
        const openShift = await CashRegisterShift.findOpenByRegister(client, companyId, register.id);
        if (register.require_shift && !openShift) {
          throw new ApiError(400, `يجب فتح وردية على الصندوق "${register.name}" قبل إرسال التحويل`);
        }
        fromShiftId = openShift?.id || null;
      }
    } else if (tr.from_bank_account_id) {
      const { account: fromBank, currentBalance } = await BankAccount.lockAndGetBalance(
        client,
        companyId,
        tr.from_bank_account_id
      );
      if (currentBalance < Number(tr.amount) - 0.01) {
        throw new ApiError(
          400,
          `رصيد الحساب البنكي "${fromBank.account_name}" غير كافٍ (${currentBalance} < ${tr.amount})`
        );
      }
    }

    const inTransitAccountId =
      tr.in_transit_account_id || (await resolveAccount(client, companyId, 'CASH_IN_TRANSIT'));

    const baseAmt = round2(Number(tr.amount) * Number(tr.exchange_rate || 1));
    const lines = [
      {
        account_id: inTransitAccountId,
        debit: baseAmt,
        credit: 0,
        description: `إرسال تحويل ${tr.transfer_number} (في الطريق)`,
      },
      {
        account_id: tr.from_account_id,
        debit: 0,
        credit: baseAmt,
        description: `خروج تحويل ${tr.transfer_number} من المصدر`,
      },
    ];
    assertBalanced(lines, 'في إرسال التحويل المالي');

    const dispatchJe = await JournalEntry.create(client, companyId, {
      entry_date: tr.transfer_date,
      description: `إرسال تحويل مالي ${tr.transfer_number}`,
      source_type: 'cash_transfer_dispatch',
      source_id: tr.id,
      created_by: userId,
      lines,
    });
    await verifyJournalEntry(client, dispatchJe.id, 'في إرسال التحويل المالي');
    await JournalEntry.post(client, companyId, dispatchJe.id, userId);

    // إنشاء حركة بنكية صادرة إذا كان المصدر بنكاً
    if (tr.from_bank_account_id) {
      const txNum = await NumberingService.next(client, companyId, 'bank_transaction', {
        prefix: 'BNK-',
        pad: 5,
      });
      await BankTransaction.create(client, companyId, {
        bank_account_id: tr.from_bank_account_id,
        transaction_number: txNum,
        transaction_date: tr.transfer_date,
        transaction_type: 'transfer_out',
        direction: 'out',
        amount: tr.amount,
        currency_id: tr.currency_id,
        exchange_rate: tr.exchange_rate,
        counter_account_id: inTransitAccountId,
        source_type: 'cash_transfer',
        source_id: tr.id,
        movement_stage: 'cleared',
        reference_number: tr.external_reference || tr.transfer_number,
        journal_entry_id: dispatchJe.id,
        status: 'posted',
        description: `إرسال تحويل مالي ${tr.transfer_number}`,
        created_by: userId,
        posted_by: userId,
      });
    }

    await client.query(
      `UPDATE cash_transfers
       SET status = 'in_transit',
           from_shift_id = $1,
           in_transit_account_id = $2,
           dispatch_journal_entry_id = $3,
           dispatched_by = $4,
           dispatched_at = NOW()
       WHERE id = $5 AND company_id = $6`,
      [fromShiftId, inTransitAccountId, dispatchJe.id, userId, tr.id, companyId]
    );

    await client.query('COMMIT');
    transactionStarted = false;
    return CashRegister.findTransferById(null, companyId, tr.id);
  } catch (err) {
    await safeRollback(client, transactionStarted, 'dispatchTransfer');
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 7) تأكيد استلام التحويل (in_transit -> confirmed)
// ═══════════════════════════════════════════════════════════════

const confirmTransferReceipt = async (companyId, userId, transferId, payload = {}) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const trRes = await client.query(
      `SELECT * FROM cash_transfers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [transferId, companyId]
    );
    if (!trRes.rowCount) throw new ApiError(404, 'التحويل المالي غير موجود');
    const tr = trRes.rows[0];

    if (tr.status !== 'in_transit') {
      throw new ApiError(
        400,
        `لا يمكن تأكيد استلام تحويل في حالة "${tr.status}" — يجب أن يكون في حالة in_transit`
      );
    }

    // قفل الوجهة وفحص الوردية
    let toShiftId = payload.to_shift_id || tr.to_shift_id || null;
    if (tr.to_cash_register_id) {
      const { register } = await CashRegister.lockAndGetBalance(
        client,
        companyId,
        tr.to_cash_register_id
      );
      if (!toShiftId) {
        const openShift = await CashRegisterShift.findOpenByRegister(client, companyId, register.id);
        if (register.require_shift && !openShift) {
          throw new ApiError(
            400,
            `يجب فتح وردية على الصندوق المستلم "${register.name}" لتأكيد الاستلام`
          );
        }
        toShiftId = openShift?.id || null;
      }
    } else if (tr.to_bank_account_id) {
      await BankAccount.lockAndGetBalance(client, companyId, tr.to_bank_account_id);
    }

    const receiptDate = payload.receipt_date || (await todayDb(client));
    const baseAmt = round2(Number(tr.amount) * Number(tr.exchange_rate || 1));

    const lines = [
      {
        account_id: tr.to_account_id,
        debit: baseAmt,
        credit: 0,
        description: `استلام تحويل ${tr.transfer_number}`,
      },
      {
        account_id: tr.in_transit_account_id,
        debit: 0,
        credit: baseAmt,
        description: `إقفال تحويل في الطريق ${tr.transfer_number}`,
      },
    ];
    assertBalanced(lines, 'في تأكيد استلام التحويل');

    const receiptJe = await JournalEntry.create(client, companyId, {
      entry_date: receiptDate,
      description: `تأكيد استلام تحويل مالي ${tr.transfer_number}`,
      source_type: 'cash_transfer_receipt',
      source_id: tr.id,
      created_by: userId,
      lines,
    });
    await verifyJournalEntry(client, receiptJe.id, 'في تأكيد استلام التحويل');
    await JournalEntry.post(client, companyId, receiptJe.id, userId);

    const destAmount = round2(tr.to_amount ?? tr.amount);

    if (tr.to_bank_account_id) {
      const txNum = await NumberingService.next(client, companyId, 'bank_transaction', {
        prefix: 'BNK-',
        pad: 5,
      });
      await BankTransaction.create(client, companyId, {
        bank_account_id: tr.to_bank_account_id,
        transaction_number: txNum,
        transaction_date: receiptDate,
        transaction_type: 'transfer_in',
        direction: 'in',
        amount: destAmount,
        currency_id: tr.to_currency_id || tr.currency_id,
        exchange_rate: tr.exchange_rate,
        counter_account_id: tr.in_transit_account_id,
        source_type: 'cash_transfer',
        source_id: tr.id,
        movement_stage: 'cleared',
        reference_number: tr.external_reference || tr.transfer_number,
        journal_entry_id: receiptJe.id,
        status: 'posted',
        description: `استلام تحويل مالي ${tr.transfer_number}`,
        created_by: userId,
        posted_by: userId,
      });
    }

    await client.query(
      `UPDATE cash_transfers
       SET status = 'confirmed',
           to_shift_id = $1,
           receipt_journal_entry_id = $2,
           journal_entry_id = $2,
           received_by = $3,
           received_at = NOW(),
           confirmed_by = $3,
           confirmed_at = NOW()
       WHERE id = $4 AND company_id = $5`,
      [toShiftId, receiptJe.id, userId, tr.id, companyId]
    );

    await client.query('COMMIT');
    transactionStarted = false;
    return CashRegister.findTransferById(null, companyId, tr.id);
  } catch (err) {
    await safeRollback(client, transactionStarted, 'confirmTransferReceipt');
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 8) إلغاء تحويل مالي (عكس القيود والحركات البنكية بأمان)
// ═══════════════════════════════════════════════════════════════

const cancelTransfer = async (companyId, userId, transferId, reason = null) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setAuditContext(client, companyId, userId);

    const trRes = await client.query(
      `SELECT * FROM cash_transfers WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [transferId, companyId]
    );
    const transfer = trRes.rows[0];
    if (!transfer) throw new ApiError(404, 'سند التحويل النقدي غير موجود');
    if (['cancelled', 'rejected'].includes(transfer.status)) {
      throw new ApiError(400, `التحويل في حالة "${transfer.status}" بالفعل`);
    }

    // إغلاق طلب الموافقة النشط إن وُجد
    if (transfer.approval_request_id) {
      await client.query(
        `UPDATE approval_request_steps
         SET status = 'cancelled', is_active_step = FALSE
         WHERE request_id = $1 AND status IN ('pending', 'waiting')`,
        [transfer.approval_request_id]
      );
      await client.query(
        `UPDATE approval_requests
         SET status = 'cancelled', final_decision_by = $1, final_decision_at = NOW(), final_comment = $2
         WHERE id = $3 AND status IN ('pending', 'returned_for_edit')`,
        [userId, reason, transfer.approval_request_id]
      );
    }

    // التحقق من رصيد الوجهة عند إلغاء تحويل مؤكد
    if (transfer.status === 'confirmed') {
      const destAmt = round2(transfer.to_amount ?? transfer.amount);
      if (transfer.to_cash_register_id) {
        const { currentBalance } = await CashRegister.lockAndGetBalance(
          client,
          companyId,
          transfer.to_cash_register_id
        );
        if (currentBalance < destAmt - 0.01) {
          throw new ApiError(
            400,
            `لا يمكن إلغاء التحويل لأن رصيد الصندوق المستلم (${currentBalance}) سيصبح سالباً`
          );
        }
      } else if (transfer.to_bank_account_id) {
        const { currentBalance } = await BankAccount.lockAndGetBalance(
          client,
          companyId,
          transfer.to_bank_account_id
        );
        if (currentBalance < destAmt - 0.01) {
          throw new ApiError(
            400,
            `لا يمكن إلغاء التحويل لأن رصيد البنك المستلم (${currentBalance}) سيصبح سالباً`
          );
        }
      }
    }

    if (transfer.receipt_journal_entry_id) {
      await reverseJournal(
        client,
        companyId,
        userId,
        transfer.receipt_journal_entry_id,
        `عكس استلام تحويل ${transfer.transfer_number}`,
        transfer.id
      );
    } else if (transfer.status === 'confirmed' && transfer.journal_entry_id) {
      await reverseJournal(
        client,
        companyId,
        userId,
        transfer.journal_entry_id,
        `عكس تحويل ${transfer.transfer_number}`,
        transfer.id
      );
    }

    if (transfer.dispatch_journal_entry_id) {
      await reverseJournal(
        client,
        companyId,
        userId,
        transfer.dispatch_journal_entry_id,
        `عكس إرسال تحويل ${transfer.transfer_number}`,
        transfer.id
      );
    }

    const bankTxs = await client.query(
      `SELECT * FROM bank_account_transactions
       WHERE company_id = $1 AND source_type = 'cash_transfer' AND source_id = $2
         AND status = 'posted' AND movement_stage <> 'reversed'`,
      [companyId, transfer.id]
    );
    for (const btx of bankTxs.rows) {
      const revNum = await NumberingService.next(client, companyId, 'bank_transaction', {
        prefix: 'BNK-',
        pad: 5,
      });
      await BankTransaction.create(client, companyId, {
        bank_account_id: btx.bank_account_id,
        transaction_number: revNum,
        transaction_date: await todayDb(client),
        transaction_type: 'adjustment',
        direction: btx.direction === 'in' ? 'out' : 'in',
        amount: btx.amount,
        currency_id: btx.currency_id,
        exchange_rate: btx.exchange_rate,
        counter_account_id: btx.counter_account_id,
        source_type: 'cash_transfer',
        source_id: transfer.id,
        movement_stage: 'reversed',
        reversal_of_id: btx.id,
        status: 'posted',
        description: `عكس حركة تحويل ${transfer.transfer_number}`,
        created_by: userId,
        posted_by: userId,
      });
      await client.query(
        `UPDATE bank_account_transactions
         SET movement_stage = 'reversed', cancelled_by = $1, cancelled_at = NOW()
         WHERE id = $2 AND company_id = $3`,
        [userId, btx.id, companyId]
      );
    }

    await client.query(
      `UPDATE cash_transfers
       SET status = 'cancelled', cancelled_by = $1, cancelled_at = NOW(), cancel_reason = $2
       WHERE id = $3 AND company_id = $4`,
      [userId, reason, transferId, companyId]
    );

    await client.query('COMMIT');
    transactionStarted = false;
    return CashRegister.findTransferById(null, companyId, transferId);
  } catch (err) {
    await safeRollback(client, transactionStarted, 'cancelTransfer');
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 9) أرصدة الصندوق وكشف الحساب التفصيلي
// ═══════════════════════════════════════════════════════════════

const getRegisterBalance = async (companyId, registerId) => {
  const register = await CashRegister.findById(null, companyId, registerId);
  if (!register) throw new ApiError(404, 'الصندوق غير موجود');
  if (!register.account_id) throw new ApiError(400, 'هذا الصندوق غير مرتبط بحساب في شجرة الحسابات');

  const balRes = await pool.query(
    `SELECT COALESCE(SUM(jel.debit - jel.credit), 0)::numeric AS net
     FROM journal_entry_lines jel
     INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
     WHERE je.company_id = $1
       AND jel.account_id = $2
       AND je.status = 'posted'`,
    [companyId, register.account_id]
  );

  return round2(balRes.rows[0]?.net || 0);
};

const getRegisterBalanceAtDate = async (companyId, registerId, targetDate = null, inclusive = false) => {
  const register = await CashRegister.findById(null, companyId, registerId);
  if (!register) throw new ApiError(404, 'الصندوق غير موجود');
  if (!register.account_id) throw new ApiError(400, 'هذا الصندوق غير مرتبط بحساب في شجرة الحسابات');

  if (!targetDate) return 0;

  const op = inclusive ? '<=' : '<';
  const balRes = await pool.query(
    `SELECT COALESCE(SUM(jel.debit - jel.credit), 0)::numeric AS net
     FROM journal_entry_lines jel
     INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
     WHERE je.company_id = $1
       AND jel.account_id = $2
       AND je.status = 'posted'
       AND je.entry_date::date ${op} $3::date`,
    [companyId, register.account_id, targetDate]
  );

  return round2(balRes.rows[0]?.net || 0);
};

const getRegisterStatement = async (companyId, registerId, { date_from, date_to } = {}) => {
  const register = await CashRegister.findById(null, companyId, registerId);
  if (!register) throw new ApiError(404, 'الصندوق النقدي غير موجود');
  if (!register.account_id) throw new ApiError(400, 'هذا الصندوق غير مرتبط بحساب في شجرة الحسابات');

  let openingBalance = 0;
  if (date_from) {
    openingBalance = await getRegisterBalanceAtDate(companyId, registerId, date_from, false);
  }

  const params = [companyId, register.account_id];
  const conditions = ['je.company_id = $1', 'jel.account_id = $2', "je.status = 'posted'"];
  if (date_from) {
    params.push(date_from);
    conditions.push(`je.entry_date::date >= $${params.length}::date`);
  }
  if (date_to) {
    params.push(date_to);
    conditions.push(`je.entry_date::date <= $${params.length}::date`);
  }

  const movesRes = await pool.query(
    `SELECT
       jel.id,
       je.id AS journal_entry_id,
       je.entry_date,
       je.entry_number,
       je.source_type AS reference_type,
       COALESCE(p.voucher_number, ex.expense_number, ct.transfer_number, je.entry_number::text) AS reference_number,
       COALESCE(NULLIF(jel.description, ''), je.description) AS description,
       COALESCE(jel.debit, 0)::numeric AS debit,
       COALESCE(jel.credit, 0)::numeric AS credit,
       u.name AS created_by_name
     FROM journal_entry_lines jel
     INNER JOIN journal_entries je ON je.id = jel.journal_entry_id
     LEFT JOIN payments p ON je.source_type = 'payment' AND p.id = je.source_id
     LEFT JOIN expenses ex ON je.source_type = 'expense' AND ex.id = je.source_id
     LEFT JOIN cash_transfers ct ON je.source_type IN ('cash_transfer','cash_transfer_dispatch','cash_transfer_receipt') AND ct.id = je.source_id
     LEFT JOIN users u ON u.id = je.created_by
     WHERE ${conditions.join(' AND ')}
     ORDER BY je.entry_date ASC, je.created_at ASC, jel.id ASC`,
    params
  );

  let runningBalance = openingBalance;
  let totalDebit = 0;
  let totalCredit = 0;

  const movements = movesRes.rows.map((row) => {
    const debit = round2(row.debit || 0);
    const credit = round2(row.credit || 0);
    totalDebit = round2(totalDebit + debit);
    totalCredit = round2(totalCredit + credit);
    runningBalance = round2(runningBalance + debit - credit);
    return { ...row, debit, credit, balance: runningBalance };
  });

  return {
    register: {
      id: register.id,
      name: register.name,
      code: register.code,
      currency_code: register.currency_code,
      current_balance: round2(register.current_balance || 0),
      account_id: register.account_id,
      account_code: register.account_code,
      branch_name: register.branch_name,
    },
    opening_balance: openingBalance,
    total_debit: totalDebit,
    total_credit: totalCredit,
    closing_balance: round2(openingBalance + totalDebit - totalCredit),
    movements,
  };
};

// ═══════════════════════════════════════════════════════════════
// Exports
// ═══════════════════════════════════════════════════════════════

module.exports = {
  createRegister,
  updateRegister,
  openRegisterWithOpeningBalance,
  createTransfer,
  submitTransfer,
  approveTransfer,
  rejectTransfer,
  dispatchTransfer,
  confirmTransferReceipt,
  cancelTransfer,
  getRegisterBalance,
  getRegisterBalanceAtDate,
  getRegisterStatement,
};