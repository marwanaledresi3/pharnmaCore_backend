// services/expenseService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const Expense = require('../models/Expense');
const CashRegister = require('../models/CashRegister');
const BankAccount = require('../models/BankAccount');
const BankTransaction = require('../models/BankTransaction');
const CashRegisterShift = require('../models/CashRegisterShift');
const JournalEntry = require('../models/JournalEntry');
const NumberingService = require('./numberingService');
const settingsService = require('./settingsService');
const approvalEngine = require('./approvals/approvalEngineService');
const {
  round2,
  assertBalanced,
  requireActiveAccounts,
  verifyJournalEntry,
  buildExpenseLines,
  buildExpensePayLines,
} = require('./journalHelper');
const { setTenantContext, resolveOrEnsureAccount } = require('./treasury/treasuryHelper');

const addDays = (isoDate, days) => {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

const todayDb = async (client) => {
  const r = await client.query('SELECT CURRENT_DATE AS d');
  return r.rows[0].d;
};

const paymentReferenceForExpense = (expenseId) => `EXP:${expenseId}`;

async function resolveProjectContext(client, companyId, projectId) {
  if (!projectId) return null;
  const r = await client.query(
    `SELECT id, project_number, name, cost_center_id, status
     FROM projects
     WHERE id = $1 AND company_id = $2
     LIMIT 1`,
    [projectId, companyId]
  );
  if (!r.rowCount) {
    throw new ApiError(400, 'المشروع المحدد غير موجود ضمن المنشأة');
  }
  return r.rows[0];
}

async function resolvePayableAccount(client, companyId) {
  for (const code of ['2110', '211']) {
    const r = await client.query(
      `SELECT id, is_active FROM chart_of_accounts WHERE company_id = $1 AND code = $2 LIMIT 1`,
      [companyId, code]
    );
    if (r.rowCount) {
      if (!r.rows[0].is_active) throw new ApiError(400, `الحساب المحاسبي ${code} غير نشط`);
      return r.rows[0].id;
    }
  }
  return resolveOrEnsureAccount(client, companyId, {
    code: '2110',
    name: 'الذمم الدائنة (الموردون)',
    accountType: 'liability',
    parentCode: '2100',
  });
}

async function resolvePaymentSource(client, companyId, method, {
  cashRegisterId = null,
  bankAccountId = null,
  paidAmount = 0,
  paidBase = 0,
  enforceBalance = true,
} = {}) {
  const isBank = method === 'bank' || method === 'cheque';

  if (isBank) {
    let targetBankId = bankAccountId;
    if (!targetBankId) {
      const def = await client.query(
        `SELECT id FROM bank_accounts WHERE company_id = $1 AND is_active = TRUE ORDER BY is_default DESC, created_at ASC LIMIT 1`,
        [companyId]
      );
      if (def.rowCount) targetBankId = def.rows[0].id;
    }

    if (targetBankId) {
      const { account: bankAcc, currentBalance } = await BankAccount.lockAndGetBalance(client, companyId, targetBankId);
      if (enforceBalance && paidAmount > 0 && currentBalance < paidAmount - 0.01) {
        throw new ApiError(400, `الرصيد البنكي غير كافٍ في "${bankAcc.account_name}" (المتاح: ${currentBalance}, المطلوب: ${paidAmount})`);
      }
      return { accountId: bankAcc.account_id, registerId: null, bankAccountId: bankAcc.id, shiftId: null };
    }

    const settingsId = await settingsService.get(companyId, 'payment_bank_account_id', null, client);
    if (settingsId) {
      const chk = await client.query(
        `SELECT id FROM chart_of_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [settingsId, companyId]
      );
      if (chk.rowCount) return { accountId: settingsId, registerId: null, bankAccountId: null, shiftId: null };
    }

    const accounts = await requireActiveAccounts(client, companyId, ['1112'], 'في حساب البنك');
    return { accountId: accounts['1112'], registerId: null, bankAccountId: null, shiftId: null };
  }

  const hasReg = await client.query(
    `SELECT 1 FROM cash_registers WHERE company_id = $1 AND is_active = TRUE LIMIT 1`,
    [companyId]
  );

  if (hasReg.rowCount || cashRegisterId) {
    const resolved = await CashRegister.resolveAccount(client, companyId, { cash_register_id: cashRegisterId });
    const { register, currentBalance } = await CashRegister.lockAndGetBalance(client, companyId, resolved.id);
    if (enforceBalance && paidBase > 0 && currentBalance < paidBase - 0.01) {
      throw new ApiError(400, `رصيد الصندوق "${register.name}" غير كافٍ (المتاح: ${currentBalance}, المطلوب: ${paidBase})`);
    }
    const openShift = await CashRegisterShift.findOpenByRegister(client, companyId, register.id);
    if (enforceBalance && register.require_shift && !openShift) {
      throw new ApiError(400, `يجب فتح وردية على الصندوق "${register.name}" قبل صرف مصروف نقدي`);
    }
    return { accountId: register.account_id, registerId: register.id, bankAccountId: null, shiftId: openShift?.id || null };
  }

  const settingsId = await settingsService.get(companyId, 'payment_cash_account_id', null, client);
  if (settingsId) {
    const chk = await client.query(
      `SELECT id FROM chart_of_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [settingsId, companyId]
    );
    if (chk.rowCount) return { accountId: settingsId, registerId: null, bankAccountId: null, shiftId: null };
  }

  const accounts = await requireActiveAccounts(client, companyId, ['1111'], 'في حساب الصندوق');
  return { accountId: accounts['1111'], registerId: null, bankAccountId: null, shiftId: null };
}

/**
 * ترحيل قيد المصروف والحركة البنكية وتحديث حالته النهائية
 */
async function _postExpense(client, companyId, userId, exp, { bankAccountId = null } = {}) {
  const rate = Number(exp.exchange_rate) || 1;
  const amt = round2(exp.amount);
  const paidAmount = round2(exp.paid_amount || 0);
  const amountBase = round2(amt * rate);
  const paidBase = round2(paidAmount * rate);
  const creditBase = round2(amountBase - paidBase);
  const isCredit = exp.payment_type === 'credit' || exp.payment_type === 'partial';

  const projectCtx = exp.project_id ? await resolveProjectContext(client, companyId, exp.project_id) : null;
  const costCenterId = projectCtx?.cost_center_id || null;

  const payableAccountId = isCredit ? await resolvePayableAccount(client, companyId) : null;
  const method = exp.payment_method || 'cash';

  let paymentSource = { accountId: null, registerId: exp.cash_register_id || null, bankAccountId: null };
  if (paidBase > 0) {
    paymentSource = await resolvePaymentSource(client, companyId, method, {
      cashRegisterId: exp.cash_register_id || null,
      bankAccountId: bankAccountId || null,
      paidAmount,
      paidBase,
      enforceBalance: true,
    });
  }

  const lines = buildExpenseLines({
    accounts: {
      expenseAccountId: exp.expense_account_id,
      cashAccountId: paymentSource.accountId,
      payableAccountId,
    },
    amountBase,
    paidBase,
    creditBase,
    description: projectCtx ? `${exp.description} (${projectCtx.project_number})` : exp.description,
  }).map((l) => (costCenterId ? { ...l, cost_center_id: costCenterId } : l));
  assertBalanced(lines, 'في المصروف');

  const entry = await JournalEntry.create(client, companyId, {
    entry_date: exp.expense_date,
    description: projectCtx
      ? `مصروف مشروع ${projectCtx.name} - ${exp.description}`
      : `مصروف - ${exp.description}`,
    source_type: 'expense',
    source_id: exp.id,
    created_by: userId,
    lines,
  });
  await verifyJournalEntry(client, entry.id, 'في المصروف');
  await JournalEntry.post(client, companyId, entry.id, userId);

  const finalStatus =
    exp.payment_type === 'cash' ? 'paid' : exp.payment_type === 'partial' ? 'partial' : 'posted';

  await client.query(
    `UPDATE expenses
     SET status = $1,
         cash_register_id = COALESCE($2, cash_register_id),
         journal_entry_id = $3,
         updated_at = NOW()
     WHERE id = $4 AND company_id = $5`,
    [finalStatus, paymentSource.registerId, entry.id, exp.id, companyId]
  );

  if (paymentSource.bankAccountId && paidAmount > 0) {
    const txNum = await NumberingService.next(client, companyId, 'bank_transaction', { prefix: 'BNK-', pad: 5 });
    await BankTransaction.create(client, companyId, {
      bank_account_id: paymentSource.bankAccountId,
      transaction_number: txNum,
      transaction_date: exp.expense_date,
      transaction_type: 'payment',
      direction: 'out',
      amount: paidAmount,
      currency_id: exp.currency_id,
      exchange_rate: rate,
      counter_account_id: exp.expense_account_id,
      source_type: 'expense',
      source_id: exp.id,
      movement_stage: 'cleared',
      reference_number: exp.expense_number,
      journal_entry_id: entry.id,
      status: 'posted',
      description: `مصروف ${exp.expense_number} - ${exp.description}`,
      created_by: userId,
      posted_by: userId,
    });
  }

  return {
    status: finalStatus,
    journal_entry_id: entry.id,
    cash_register_id: paymentSource.registerId,
    bank_account_id: paymentSource.bankAccountId,
  };
}

// ═══════════════════════════════════════════════════════════════
// 1) إنشاء مصروف (يحترم مسار الموافقات تلقائياً)
// ═══════════════════════════════════════════════════════════════

const create = async (companyId, userId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  let approvalOutcome = null;
  let createdExpense = null;
  let postedInfo = null;

  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    if (!payload.description || !String(payload.description).trim()) throw new ApiError(400, 'البيان مطلوب');
    const amt = round2(Number(payload.amount));
    if (!Number.isFinite(amt) || amt <= 0) throw new ApiError(400, 'المبلغ يجب أن يكون أكبر من صفر');
    if (!payload.currency_id) throw new ApiError(400, 'currency_id مطلوب');

    const cur = await client.query(`SELECT id FROM currencies WHERE id = $1`, [payload.currency_id]);
    if (!cur.rowCount) throw new ApiError(400, 'Currency not found');

    const rate = Number(payload.exchange_rate);
    const finalRate = Number.isFinite(rate) && rate > 0 ? rate : 1;

    if (!payload.expense_account_id) throw new ApiError(400, 'يجب اختيار حساب المصروف');
    const acc = await client.query(
      `SELECT id FROM chart_of_accounts
       WHERE id = $1 AND company_id = $2 AND account_type = 'expense' AND is_active = TRUE`,
      [payload.expense_account_id, companyId]
    );
    if (!acc.rowCount) throw new ApiError(400, 'Expense account not found or inactive');
    const expenseAccountId = acc.rows[0].id;

    const projectCtx = payload.project_id
      ? await resolveProjectContext(client, companyId, payload.project_id)
      : null;

    const paymentType = payload.payment_type || 'cash';
    if (!['cash', 'credit', 'partial'].includes(paymentType)) throw new ApiError(400, 'نوع الدفع غير صحيح');

    const isCredit = paymentType === 'credit' || paymentType === 'partial';
    if (isCredit && !payload.supplier_id) throw new ApiError(400, 'المورد مطلوب للمصروف الآجل/الجزئي');

    let paidAmount = 0;
    if (paymentType === 'cash') paidAmount = amt;
    else if (paymentType === 'partial') {
      paidAmount = round2(Number(payload.paid_amount || 0));
      if (paidAmount <= 0 || paidAmount >= amt) throw new ApiError(400, 'المبلغ المدفوع يجب أن يكون بين 0 والإجمالي');
    } else if (Number(payload.paid_amount) > 0) {
      throw new ApiError(400, 'المصروف الآجل لا يحتوي مبلغاً مدفوعاً');
    }

    const expenseDate = payload.expense_date || (await todayDb(client));
    const dueDate = payload.due_date || (isCredit ? addDays(expenseDate, 30) : null);
    const expenseNumber = await NumberingService.next(client, companyId, 'expense');
    const method = payload.payment_method || 'cash';

    createdExpense = await Expense.create(client, companyId, {
      expense_number: expenseNumber,
      expense_date: expenseDate,
      expense_category: payload.expense_category || 'other',
      expense_account_id: expenseAccountId,
      supplier_id: payload.supplier_id || null,
      project_id: projectCtx ? projectCtx.id : null,
      description: payload.description,
      amount: amt,
      currency_id: payload.currency_id,
      exchange_rate: finalRate,
      payment_type: paymentType,
      payment_method: paymentType !== 'credit' ? method : null,
      cash_register_id: paymentType !== 'credit' && method === 'cash' ? (payload.cash_register_id || null) : null,
      paid_amount: paidAmount,
      due_date: dueDate,
      status: 'draft',
      journal_entry_id: null,
      external_reference: payload.external_reference || null,
      created_by: userId,
    });

    const fullExpRes = await client.query(`SELECT * FROM expenses WHERE id = $1`, [createdExpense.id]);
    const expRow = fullExpRes.rows[0];

    if (!payload.save_as_draft) {
      const amountBase = round2(amt * finalRate);
      approvalOutcome = await approvalEngine.submitDocument(
        companyId,
        userId,
        {
          document_type: 'expense',
          entity_table: 'expenses',
          entity_id: expRow.id,
          document_number: expRow.expense_number,
          title: `مصروف ${expRow.expense_number}: ${expRow.description}`,
          amount: amountBase,
          currency_id: expRow.currency_id,
          payment_type: expRow.payment_type,
          category: expRow.expense_category,
          metadata: {
            project_id: expRow.project_id || null,
            bank_account_id: payload.bank_account_id || null,
            cash_register_id: payload.cash_register_id || null,
          },
        },
        client
      );

      if (approvalOutcome.auto_approved) {
        postedInfo = await _postExpense(client, companyId, userId, expRow, {
          bankAccountId: payload.bank_account_id || null,
        });
      }
    }

    await client.query('COMMIT');
    transactionStarted = false;
  } catch (err) {
    if (transactionStarted) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }

  if (approvalOutcome) {
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
  }

  return Expense.findById(companyId, createdExpense.id).then((row) => ({
    ...row,
    ...(postedInfo || {}),
    pending_approval: Boolean(approvalOutcome && !approvalOutcome.auto_approved),
    approval_request: approvalOutcome?.request || null,
  }));
};

// إرسال مصروف مسودة/معاد للاعتماد
const submit = async (companyId, userId, expenseId, payload = {}) => {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const r = await client.query(
      `SELECT * FROM expenses WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [expenseId, companyId]
    );
    if (!r.rowCount) throw new ApiError(404, 'المصروف غير موجود');
    const exp = r.rows[0];
    if (!['draft', 'returned_for_edit'].includes(exp.status)) {
      throw new ApiError(400, `لا يمكن إرسال مصروف في حالة "${exp.status}"`);
    }

    const amountBase = round2(Number(exp.amount) * Number(exp.exchange_rate || 1));
    approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'expense',
        entity_table: 'expenses',
        entity_id: exp.id,
        document_number: exp.expense_number,
        title: `مصروف ${exp.expense_number}: ${exp.description}`,
        amount: amountBase,
        currency_id: exp.currency_id,
        payment_type: exp.payment_type,
        category: exp.expense_category,
        metadata: {
          project_id: exp.project_id || null,
          bank_account_id: payload.bank_account_id || null,
          cash_register_id: exp.cash_register_id || null,
        },
      },
      client
    );

    if (approvalOutcome.auto_approved) {
      await _postExpense(client, companyId, userId, exp, {
        bankAccountId: payload.bank_account_id || null,
      });
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  if (approvalOutcome) {
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
  }
  return Expense.findById(companyId, expenseId);
};

// ترحيل مصروف معتمد من محرك الموافقات
const postApproved = async (companyId, userId, expenseId, payload = {}) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const r = await client.query(
      `SELECT e.*, ar.metadata AS ar_metadata
       FROM expenses e
       LEFT JOIN approval_requests ar ON ar.id = e.approval_request_id
       WHERE e.id = $1 AND e.company_id = $2
       FOR UPDATE OF e`,
      [expenseId, companyId]
    );
    if (!r.rowCount) throw new ApiError(404, 'المصروف غير موجود');
    const exp = r.rows[0];

    if (exp.status !== 'approved') {
      throw new ApiError(400, `المصروف في حالة "${exp.status}" ويجب اعتماده أولاً`);
    }
    if (exp.journal_entry_id) {
      throw new ApiError(400, 'المصروف مرحّل مسبقاً');
    }

    const bankAccountId = payload.bank_account_id || exp.ar_metadata?.bank_account_id || null;
    await _postExpense(client, companyId, userId, exp, { bankAccountId });

    await client.query('COMMIT');
    return Expense.findById(companyId, expenseId);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 2) دفع مصروف آجل/جزئي (pay)
// ═══════════════════════════════════════════════════════════════

const pay = async (companyId, userId, expenseId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const expRes = await client.query(
      `SELECT * FROM expenses
       WHERE id = $1 AND company_id = $2 AND status IN ('posted', 'partial')
       FOR UPDATE`,
      [expenseId, companyId]
    );
    const exp = expRes.rows[0];
    if (!exp) throw new ApiError(404, 'المصروف غير موجود أو غير قابل للدفع');

    const remaining = round2(Number(exp.amount) - Number(exp.paid_amount || 0));
    if (remaining <= 0.01) throw new ApiError(400, 'المصروف مدفوع بالكامل');

    const amt = round2(Number(payload.amount || remaining));
    if (!Number.isFinite(amt) || amt <= 0 || amt > remaining + 0.01) {
      throw new ApiError(400, `المبلغ يجب أن يكون بين 0 و ${remaining}`);
    }

    const paymentDate = payload.payment_date || (await todayDb(client));
    const method = payload.method || exp.payment_method || 'bank';
    const rate = Number(exp.exchange_rate) || 1;
    const amountBase = round2(amt * rate);

    const payableAccountId = await resolvePayableAccount(client, companyId);
    const paymentSource = await resolvePaymentSource(client, companyId, method, {
      cashRegisterId: payload.cash_register_id || null,
      bankAccountId: payload.bank_account_id || null,
      paidAmount: amt,
      paidBase: amountBase,
    });

    const voucherNumber = await NumberingService.next(client, companyId, 'payment_voucher');

    const lines = buildExpensePayLines({
      accounts: { payableAccountId, cashAccountId: paymentSource.accountId },
      amountBase,
      reference: exp.expense_number,
    });
    assertBalanced(lines, 'في دفع المصروف');

    const entry = await JournalEntry.create(client, companyId, {
      entry_date: paymentDate,
      description: `دفع مصروف ${exp.expense_number}`,
      source_type: 'payment',
      source_id: null,
      created_by: userId,
      lines,
    });
    await verifyJournalEntry(client, entry.id, 'في دفع المصروف');

    const paymentInsert = await client.query(
      `INSERT INTO payments
         (company_id, payment_type, amount, currency_id, exchange_rate, payment_date, method,
          reference, created_by, voucher_number, supplier_id, description,
          journal_entry_id, cash_register_id, bank_account_id, cash_register_shift_id,
          counter_account_id, status, confirmed_by, confirmed_at)
       VALUES ($1,'pay',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'confirmed',$8,NOW())
       RETURNING id`,
      [
        companyId, amt, exp.currency_id, rate, paymentDate, method,
        paymentReferenceForExpense(expenseId),
        userId, voucherNumber, exp.supplier_id,
        `دفع مصروف ${exp.expense_number}`,
        entry.id,
        paymentSource.registerId,
        paymentSource.bankAccountId,
        paymentSource.shiftId,
        payableAccountId,
      ]
    );
    const paymentId = paymentInsert.rows[0].id;

    await client.query(`UPDATE journal_entries SET source_id = $1 WHERE id = $2 AND company_id = $3`, [paymentId, entry.id, companyId]);
    await JournalEntry.post(client, companyId, entry.id, userId);

    if (paymentSource.bankAccountId) {
      const txNum = await NumberingService.next(client, companyId, 'bank_transaction', { prefix: 'BNK-', pad: 5 });
      const bat = await BankTransaction.create(client, companyId, {
        bank_account_id: paymentSource.bankAccountId,
        transaction_number: txNum,
        transaction_date: paymentDate,
        transaction_type: 'payment',
        direction: 'out',
        amount: amt,
        currency_id: exp.currency_id,
        exchange_rate: rate,
        counter_account_id: payableAccountId,
        source_type: 'payment',
        source_id: paymentId,
        movement_stage: 'cleared',
        reference_number: voucherNumber,
        journal_entry_id: entry.id,
        status: 'posted',
        description: `دفع مصروف ${exp.expense_number}`,
        created_by: userId,
        posted_by: userId,
      });
      await client.query(`UPDATE payments SET bank_transaction_id = $1 WHERE id = $2`, [bat.id, paymentId]);
    }

    const newPaid = round2(Number(exp.paid_amount || 0) + amt);
    const newStatus = newPaid >= Number(exp.amount) - 0.01 ? 'paid' : 'partial';

    await client.query(
      `UPDATE expenses SET paid_amount = $1, status = $2, updated_at = NOW() WHERE id = $3 AND company_id = $4`,
      [newPaid, newStatus, expenseId, companyId]
    );

    await client.query('COMMIT');
    transactionStarted = false;

    return {
      id: expenseId,
      status: newStatus,
      paid_amount: newPaid,
      payment_id: paymentId,
      journal_entry_id: entry.id,
      cash_register_id: paymentSource.registerId,
      bank_account_id: paymentSource.bankAccountId,
    };
  } catch (err) {
    if (transactionStarted) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 3) إلغاء وحذف مصروف
// ═══════════════════════════════════════════════════════════════

const cancel = async (companyId, userId, expenseId) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const expRes = await client.query(
      `SELECT * FROM expenses WHERE id = $1 AND company_id = $2 AND status <> 'cancelled' FOR UPDATE`,
      [expenseId, companyId]
    );
    const exp = expRes.rows[0];
    if (!exp) throw new ApiError(404, 'المصروف غير موجود');
    if (exp.status === 'paid') {
      throw new ApiError(400, 'لا يمكن إلغاء مصروف مدفوع بالكامل — استخدم الاسترداد');
    }

    if (exp.approval_request_id) {
      await client.query(
        `UPDATE approval_request_steps SET status = 'cancelled', is_active_step = FALSE
         WHERE request_id = $1 AND status IN ('pending', 'waiting')`,
        [exp.approval_request_id]
      );
      await client.query(
        `UPDATE approval_requests SET status = 'cancelled', final_decision_by = $1, final_decision_at = NOW()
         WHERE id = $2 AND status IN ('pending', 'returned_for_edit')`,
        [userId, exp.approval_request_id]
      );
    }

    if (exp.journal_entry_id) {
      const original = await JournalEntry.findById(companyId, exp.journal_entry_id, client);
      if (!original?.lines?.length) throw new ApiError(409, 'Cannot cancel: original journal entry not found');

      const reversedLines = original.lines.map((l) => ({
        account_id: l.account_id,
        cost_center_id: l.cost_center_id || null,
        debit: Number(l.credit),
        credit: Number(l.debit),
        description: `إلغاء: ${l.description || ''}`,
      }));
      assertBalanced(reversedLines, 'في عكس قيد المصروف');

      const reverse = await JournalEntry.create(client, companyId, {
        entry_date: await todayDb(client),
        description: `إلغاء مصروف ${exp.expense_number}`,
        source_type: 'adjustment',
        source_id: expenseId,
        created_by: userId,
        lines: reversedLines,
      });
      await verifyJournalEntry(client, reverse.id, 'في عكس قيد المصروف');
      await JournalEntry.post(client, companyId, reverse.id, userId);
    }

    const paymentsRes = await client.query(
      `SELECT id, journal_entry_id FROM payments
       WHERE company_id = $1 AND reference = $2 AND status = 'confirmed' AND journal_entry_id IS NOT NULL`,
      [companyId, paymentReferenceForExpense(expenseId)]
    );

    for (const p of paymentsRes.rows) {
      const original = await JournalEntry.findById(companyId, p.journal_entry_id, client);
      if (original?.lines?.length) {
        const reversedLines = original.lines.map((l) => ({
          account_id: l.account_id,
          cost_center_id: l.cost_center_id || null,
          debit: Number(l.credit),
          credit: Number(l.debit),
          description: `إلغاء دفعة: ${l.description || ''}`,
        }));
        assertBalanced(reversedLines, 'في عكس دفعة المصروف');

        const reverse = await JournalEntry.create(client, companyId, {
          entry_date: await todayDb(client),
          description: `إلغاء دفعة مصروف ${exp.expense_number}`,
          source_type: 'adjustment',
          source_id: expenseId,
          created_by: userId,
          lines: reversedLines,
        });
        await verifyJournalEntry(client, reverse.id, 'في عكس دفعة المصروف');
        await JournalEntry.post(client, companyId, reverse.id, userId);
      }

      await client.query(
        `UPDATE payments SET status = 'cancelled', cancelled_by = $1, cancelled_at = NOW() WHERE id = $2`,
        [userId, p.id]
      );
    }

    const btxs = await client.query(
      `SELECT * FROM bank_account_transactions
       WHERE company_id = $1 AND status = 'posted' AND movement_stage <> 'reversed'
         AND ((source_type = 'expense' AND source_id = $2)
           OR (source_type = 'payment' AND source_id = ANY($3::uuid[])))`,
      [companyId, expenseId, paymentsRes.rows.map((p) => p.id)]
    );
    for (const btx of btxs.rows) {
      const revNum = await NumberingService.next(client, companyId, 'bank_transaction', { prefix: 'BNK-', pad: 5 });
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
        source_type: 'expense',
        source_id: expenseId,
        movement_stage: 'reversed',
        reversal_of_id: btx.id,
        status: 'posted',
        description: `عكس حركة مصروف ${exp.expense_number}`,
        created_by: userId,
        posted_by: userId,
      });
      await client.query(
        `UPDATE bank_account_transactions SET movement_stage = 'reversed', cancelled_by = $1, cancelled_at = NOW() WHERE id = $2`,
        [userId, btx.id]
      );
    }

    await client.query(
      `UPDATE expenses SET status = 'cancelled', updated_at = NOW() WHERE id = $1 AND company_id = $2`,
      [expenseId, companyId]
    );

    await client.query('COMMIT');
    transactionStarted = false;
    return { id: expenseId, status: 'cancelled' };
  } catch (err) {
    if (transactionStarted) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
};

const remove = async (companyId, userId, expenseId) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const expRes = await client.query(
      `SELECT id, status FROM expenses WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [expenseId, companyId]
    );
    const exp = expRes.rows[0];
    if (!exp) throw new ApiError(404, 'Expense not found');
    if (exp.status !== 'cancelled') throw new ApiError(400, 'لا يمكن حذف مصروف غير ملغى — استخدم الإلغاء أولاً');

    await client.query(`DELETE FROM expenses WHERE id = $1 AND company_id = $2`, [expenseId, companyId]);

    await client.query('COMMIT');
    transactionStarted = false;
    return { id: expenseId, deleted: true };
  } catch (err) {
    if (transactionStarted) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
};

module.exports = { create, submit, postApproved, pay, cancel, remove };