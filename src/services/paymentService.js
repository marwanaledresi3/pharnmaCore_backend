// services/paymentService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const Invoice = require('../models/Invoice');
const Payment = require('../models/Payment');
const CashRegister = require('../models/CashRegister');
const BankAccount = require('../models/BankAccount');
const BankTransaction = require('../models/BankTransaction');
const CashRegisterShift = require('../models/CashRegisterShift');
const JournalEntry = require('../models/JournalEntry');
const Notification = require('../models/Notification');
const NumberingService = require('./numberingService');
const settingsService = require('./settingsService');
const {
  round2,
  assertBalanced,
  requireActiveAccounts,
  verifyJournalEntry,
  buildPaymentLines,
  buildRefundLines,
  buildCreditApplyLines,
} = require('./journalHelper');
const { setTenantContext, resolveOrEnsureAccount, todayDb } = require('./treasury/treasuryHelper');
const approvalEngine = require('./approvals/approvalEngineService');

// ═══════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════

async function resolvePartyAccountId(client, companyId, {
  partyType, // 'customer' | 'supplier'
  counter_account_id = null,
}) {
  if (counter_account_id) {
    const chk = await client.query(
      `SELECT id FROM chart_of_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [counter_account_id, companyId]
    );
    if (!chk.rowCount) throw new ApiError(400, 'الحساب المحاسبي المقابل غير موجود أو غير نشط');
    return counter_account_id;
  }

  const codes = partyType === 'customer' ? ['1120', '112'] : ['2110', '211'];
  for (const code of codes) {
    const r = await client.query(
      `SELECT id, is_active FROM chart_of_accounts WHERE company_id = $1 AND code = $2 LIMIT 1`,
      [companyId, code]
    );
    if (r.rowCount) {
      if (!r.rows[0].is_active) throw new ApiError(400, `الحساب المحاسبي ${code} غير نشط`);
      return r.rows[0].id;
    }
  }

  return resolveOrEnsureAccount(client, companyId, partyType === 'customer'
    ? { code: '1120', name: 'الذمم المدينة (العملاء)', accountType: 'asset', parentCode: '1100' }
    : { code: '2110', name: 'الذمم الدائنة (الموردون)', accountType: 'liability', parentCode: '2100' }
  );
}

/**
 * تحديد الصندوق أو الحساب البنكي + الوردية المفتوحة + فحص عدم السالب عند الصرف
 */
async function resolveCashOrBankSource(client, companyId, {
  method = 'cash',
  cash_account_id = null,
  cash_register_id = null,
  bank_account_id = null,
  cash_register_shift_id = null,
  user_branch_id = null,
  direction = 'in', // 'in' | 'out'
  amount = 0,
  amountBase = 0,
  enforceBalance = true,
} = {}) {
  const isBank = method === 'bank' || method === 'cheque';

  // 1) مسار الحساب البنكي
  if (isBank) {
    let targetBankId = bank_account_id || null;
    if (!targetBankId && !cash_account_id) {
      const defBank = await client.query(
        `SELECT id FROM bank_accounts
         WHERE company_id = $1 AND is_active = TRUE
         ORDER BY is_default DESC, created_at ASC
         LIMIT 1`,
        [companyId]
      );
      if (defBank.rowCount) targetBankId = defBank.rows[0].id;
    }

    if (targetBankId) {
      const { account: bankAcc, currentBalance } = await BankAccount.lockAndGetBalance(
        client, companyId, targetBankId
      );
      if (enforceBalance && direction === 'out' && currentBalance < Number(amount) - 0.01) {
        throw new ApiError(
          400,
          `الرصيد البنكي غير كافٍ في "${bankAcc.account_name}" (المتاح: ${currentBalance}, المطلوب: ${amount})`
        );
      }
      return {
        cashAccountId: bankAcc.account_id,
        cashRegisterId: null,
        bankAccountId: bankAcc.id,
        shiftId: null,
      };
    }

    if (cash_account_id) {
      const check = await client.query(
        `SELECT id FROM chart_of_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [cash_account_id, companyId]
      );
      if (!check.rowCount) throw new ApiError(400, 'الحساب البنكي المحاسبي المحدد غير موجود أو غير نشط');
      return { cashAccountId: cash_account_id, cashRegisterId: null, bankAccountId: null, shiftId: null };
    }

    const bankSettingId = await settingsService.get(companyId, 'payment_bank_account_id', null, client);
    if (bankSettingId) {
      const chk = await client.query(
        `SELECT id FROM chart_of_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [bankSettingId, companyId]
      );
      if (chk.rowCount) return { cashAccountId: bankSettingId, cashRegisterId: null, bankAccountId: null, shiftId: null };
    }

    const accs = await requireActiveAccounts(client, companyId, ['1112'], 'في حساب البنك');
    return { cashAccountId: accs['1112'], cashRegisterId: null, bankAccountId: null, shiftId: null };
  }

  // 2) مسار الصندوق النقدي
  if (cash_account_id && !cash_register_id) {
    const check = await client.query(
      `SELECT id FROM chart_of_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [cash_account_id, companyId]
    );
    if (!check.rowCount) throw new ApiError(400, 'الحساب النقدي المحدد غير موجود أو غير نشط');
    return { cashAccountId: cash_account_id, cashRegisterId: null, bankAccountId: null, shiftId: null };
  }

  const resolvedReg = await CashRegister.resolveAccount(client, companyId, {
    cash_register_id,
    branch_id: user_branch_id,
  });

  const { register, currentBalance } = await CashRegister.lockAndGetBalance(
    client, companyId, resolvedReg.id
  );

  if (enforceBalance && direction === 'out' && currentBalance < Number(amountBase) - 0.01) {
    throw new ApiError(
      400,
      `رصيد الصندوق "${register.name}" غير كافٍ (المتاح: ${currentBalance}, المطلوب: ${amountBase})`
    );
  }

  let shiftId = cash_register_shift_id || null;
  if (shiftId) {
    const shRes = await client.query(
      `SELECT id, cash_register_id, status FROM cash_register_shifts
       WHERE id = $1 AND company_id = $2`,
      [shiftId, companyId]
    );
    if (!shRes.rowCount || shRes.rows[0].cash_register_id !== register.id || shRes.rows[0].status !== 'open') {
      throw new ApiError(400, 'الوردية المحددة غير مفتوحة أو لا تتبع هذا الصندوق');
    }
  } else {
    const openShift = await CashRegisterShift.findOpenByRegister(client, companyId, register.id);
    if (register.require_shift && enforceBalance && !openShift) {
      throw new ApiError(400, `يجب فتح وردية على الصندوق "${register.name}" قبل تسجيل حركة نقدية`);
    }
    shiftId = openShift?.id || null;
  }

  return {
    cashAccountId: register.account_id,
    cashRegisterId: register.id,
    bankAccountId: null,
    shiftId,
  };
}

async function getInvoiceRate(client, companyId, invoiceId) {
  const r = await client.query(
    `SELECT COALESCE(so.exchange_rate, po.exchange_rate, i.exchange_rate, 1)::numeric AS rate
     FROM invoices i
     LEFT JOIN sales_orders so ON so.id = i.reference_id AND i.reference_type = 'sales_order'
     LEFT JOIN purchase_orders po ON po.id = i.reference_id AND i.reference_type = 'purchase_order'
     WHERE i.id = $1 AND i.company_id = $2`,
    [invoiceId, companyId]
  );
  return r.rowCount ? Number(r.rows[0].rate) : 1;
}

async function getCompanyBaseCurrencyId(client, companyId) {
  const r = await client.query(`SELECT currency_id FROM companies WHERE id = $1`, [companyId]);
  if (!r.rowCount) throw new ApiError(500, 'Company not found');
  return r.rows[0].currency_id;
}

async function generateVoucherNumber(client, companyId, type) {
  const seqName = type === 'receive' ? 'payment_receipt' : 'payment_voucher';
  return NumberingService.next(client, companyId, seqName);
}


async function _submitPaymentToEngine(client, companyId, userId, payment) {
  let branchId = null;
  if (payment.cash_register_id) {
    const r = await client.query(`SELECT branch_id FROM cash_registers WHERE id = $1`, [payment.cash_register_id]);
    branchId = r.rows[0]?.branch_id || null;
  } else if (payment.bank_account_id) {
    const r = await client.query(`SELECT branch_id FROM bank_accounts WHERE id = $1`, [payment.bank_account_id]);
    branchId = r.rows[0]?.branch_id || null;
  }

  const baseAmt = round2(Number(payment.amount) * Number(payment.exchange_rate || 1));
  const outcome = await approvalEngine.submitDocument(
    companyId,
    userId,
    {
      document_type: 'payment',
      entity_table: 'payments',
      entity_id: payment.id,
      document_number: payment.voucher_number,
      title: `سند ${payment.payment_type === 'receive' ? 'قبض' : 'صرف'} ${payment.voucher_number || ''}`.trim(),
      amount: baseAmt,
      currency_id: payment.currency_id,
      branch_id: branchId,
      payment_type: payment.payment_type,
      metadata: {
        method: payment.method,
        cash_register_id: payment.cash_register_id,
        bank_account_id: payment.bank_account_id,
      },
    },
    client
  );

  if (outcome.auto_approved) {
    await client.query(
      `UPDATE payments SET status = 'approved', approved_by = $1, approved_at = NOW() WHERE id = $2`,
      [userId, payment.id]
    );
  }
  return outcome;
}
/**
 * ترحيل القيد المحاسبي + الحركة البنكية (إن كان بنكياً) عند تأكيد السند
 */
async function postPaymentEffects(client, companyId, userId, payment, lines, entryDescription) {
  assertBalanced(lines, 'في الدفعة');

  const je = await JournalEntry.create(client, companyId, {
    entry_date: payment.payment_date || (await todayDb(client)),
    description: entryDescription,
    source_type: 'payment',
    source_id: payment.id,
    created_by: userId,
    lines,
  });

  await verifyJournalEntry(client, je.id, 'في الدفعة');
  await JournalEntry.post(client, companyId, je.id, userId);

  let bankTransactionId = null;
  if (payment.bank_account_id) {
    const txNum = await NumberingService.next(client, companyId, 'bank_transaction', {
      prefix: 'BNK-',
      pad: 5,
    });
    const isIn = payment.payment_type === 'receive';
    const bat = await BankTransaction.create(client, companyId, {
      bank_account_id: payment.bank_account_id,
      transaction_number: txNum,
      transaction_date: payment.payment_date,
      transaction_type: isIn ? 'receipt' : 'payment',
      direction: isIn ? 'in' : 'out',
      amount: payment.amount,
      currency_id: payment.currency_id,
      exchange_rate: payment.exchange_rate || 1,
      counter_account_id: payment.counter_account_id || null,
      source_type: 'payment',
      source_id: payment.id,
      movement_stage: 'cleared',
      reference_number: payment.reference || payment.voucher_number,
      journal_entry_id: je.id,
      status: 'posted',
      description: entryDescription,
      created_by: userId,
      posted_by: userId,
    });
    bankTransactionId = bat.id;
  }

  await client.query(
    `UPDATE payments
     SET status = 'confirmed',
         journal_entry_id = $1,
         bank_transaction_id = COALESCE($2, bank_transaction_id),
         confirmed_by = $3,
         confirmed_at = NOW()
     WHERE id = $4 AND company_id = $5`,
    [je.id, bankTransactionId, userId, payment.id, companyId]
  );

  return { journal_entry_id: je.id, bank_transaction_id: bankTransactionId };
}

// ═══════════════════════════════════════════════════════════════
// 1) سداد فاتورة بيع (receive)
// ═══════════════════════════════════════════════════════════════

const createForInvoice = async (companyId, userId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    if (payload.idempotency_key) {
      const dup = await client.query(
        `SELECT id, invoice_id FROM payments WHERE company_id = $1 AND idempotency_key = $2`,
        [companyId, payload.idempotency_key]
      );
      if (dup.rowCount) {
        const p = await Payment.findById(client, companyId, dup.rows[0].id);
        const inv = dup.rows[0].invoice_id ? await Invoice.findById(companyId, dup.rows[0].invoice_id) : null;
        await client.query('COMMIT');
        transactionStarted = false;
        return { payment: p, invoice: inv };
      }
    }

    const invRes = await client.query(
      `SELECT * FROM invoices WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [payload.invoice_id, companyId]
    );
    const inv = invRes.rows[0];
    if (!inv) throw new ApiError(404, 'Invoice not found');
    if (inv.invoice_type !== 'sales') throw new ApiError(400, 'Use createForPurchaseInvoice for purchase invoices');
    if (inv.status === 'cancelled') throw new ApiError(400, 'Invoice is cancelled');
    if (inv.status === 'paid') throw new ApiError(400, 'Invoice is already paid');

    const amount = Number(payload.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(400, 'Amount must be > 0');

    const remaining = round2(Number(inv.total) - Number(inv.paid_amount));
    if (amount > remaining + 0.01) throw new ApiError(400, `Amount exceeds remaining balance (${remaining})`);

    const invRate = await getInvoiceRate(client, companyId, inv.id);
    const amountBase = round2(amount * invRate);
    const autoConfirm = payload.auto_confirm !== false;

    const method = payload.method || 'cash';
    const source = await resolveCashOrBankSource(client, companyId, {
      method,
      cash_account_id: payload.cash_account_id || null,
      cash_register_id: payload.cash_register_id || null,
      bank_account_id: payload.bank_account_id || null,
      cash_register_shift_id: payload.cash_register_shift_id || null,
      user_branch_id: payload.user_branch_id || null,
      direction: 'in',
      amount,
      amountBase,
      enforceBalance: autoConfirm,
    });

    const partyAccountId = await resolvePartyAccountId(client, companyId, { partyType: 'customer' });
    const voucherNumber = await generateVoucherNumber(client, companyId, 'receive');

    const payment = await Payment.create(client, companyId, {
      invoice_id: inv.id,
      customer_id: inv.customer_id || null,
      cash_register_id: source.cashRegisterId,
      bank_account_id: source.bankAccountId,
      cash_register_shift_id: source.shiftId,
      counter_account_id: partyAccountId,
      payment_type: 'receive',
      amount,
      currency_id: inv.currency_id,
      exchange_rate: invRate,
      payment_date: payload.payment_date || (await todayDb(client)),
      method,
      reference: payload.reference || null,
      external_reference: payload.external_reference || null,
      description: payload.description || `دفعة فاتورة ${inv.invoice_number}`,
      voucher_number: voucherNumber,
      idempotency_key: payload.idempotency_key || null,
      status: 'draft',
      created_by: userId,
    });

    let updatedInv = inv;
    if (autoConfirm) {
      const lines = buildPaymentLines({
        accounts: { cashAccountId: source.cashAccountId, partyAccountId },
        amount: amountBase,
        direction: 'receive',
        reference: inv.invoice_number,
        description: `دفعة فاتورة ${inv.invoice_number}`,
      });
      await postPaymentEffects(client, companyId, userId, payment, lines, `دفعة فاتورة ${inv.invoice_number}`);
      updatedInv = await Invoice.updatePaidAmount(client, inv.id);
    }

    const fullPayment = await Payment.findById(client, companyId, payment.id);
    await client.query('COMMIT');
    transactionStarted = false;

    if (autoConfirm) {
      try {
        const notifyClient = await pool.connect();
        try {
          await Notification.create(notifyClient, {
            companyId,
            type: 'payment_received',
            title: `دفعة مستلمة: ${voucherNumber}`,
            message: `استلمت ${amount} على الفاتورة ${inv.invoice_number}.`,
            metadata: {
              payment_id: payment.id,
              invoice_id: inv.id,
              cash_register_id: source.cashRegisterId,
              bank_account_id: source.bankAccountId,
              amount,
            },
            referenceType: 'payment',
            referenceId: payment.id,
            uniqueKey: `payment_received:${payment.id}`,
          });
        } finally {
          notifyClient.release();
        }
      } catch (e) {
        console.error('[payment] notification failed:', e.message);
      }
    }

    return { payment: fullPayment, invoice: updatedInv };
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (_) {}
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 2) دفع فاتورة شراء (pay)
// ═══════════════════════════════════════════════════════════════

const createForPurchaseInvoice = async (companyId, userId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    if (payload.idempotency_key) {
      const dup = await client.query(
        `SELECT id, invoice_id FROM payments WHERE company_id = $1 AND idempotency_key = $2`,
        [companyId, payload.idempotency_key]
      );
      if (dup.rowCount) {
        const p = await Payment.findById(client, companyId, dup.rows[0].id);
        const inv = dup.rows[0].invoice_id ? await Invoice.findById(companyId, dup.rows[0].invoice_id) : null;
        await client.query('COMMIT');
        transactionStarted = false;
        return { payment: p, invoice: inv };
      }
    }

    const invRes = await client.query(
      `SELECT * FROM invoices WHERE id = $1 AND company_id = $2 AND invoice_type = 'purchase' FOR UPDATE`,
      [payload.invoice_id, companyId]
    );
    const inv = invRes.rows[0];
    if (!inv) throw new ApiError(404, 'Purchase invoice not found');
    if (inv.status === 'cancelled') throw new ApiError(400, 'Invoice is cancelled');
    if (inv.status === 'paid') throw new ApiError(400, 'Invoice is already paid');

    const amount = Number(payload.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw new ApiError(400, 'Amount must be > 0');

    const remaining = round2(Number(inv.total) - Number(inv.paid_amount));
    if (amount > remaining + 0.01) throw new ApiError(400, `Amount exceeds remaining balance (${remaining})`);

    const invRate = await getInvoiceRate(client, companyId, inv.id);
    const amountBase = round2(amount * invRate);
    const autoConfirm = payload.auto_confirm !== false;

    const method = payload.method || 'cash';
    const source = await resolveCashOrBankSource(client, companyId, {
      method,
      cash_account_id: payload.cash_account_id || null,
      cash_register_id: payload.cash_register_id || null,
      bank_account_id: payload.bank_account_id || null,
      cash_register_shift_id: payload.cash_register_shift_id || null,
      user_branch_id: payload.user_branch_id || null,
      direction: 'out',
      amount,
      amountBase,
      enforceBalance: autoConfirm,
    });

    const partyAccountId = await resolvePartyAccountId(client, companyId, { partyType: 'supplier' });
    const voucherNumber = await generateVoucherNumber(client, companyId, 'pay');

    const payment = await Payment.create(client, companyId, {
      invoice_id: inv.id,
      supplier_id: inv.supplier_id || null,
      cash_register_id: source.cashRegisterId,
      bank_account_id: source.bankAccountId,
      cash_register_shift_id: source.shiftId,
      counter_account_id: partyAccountId,
      payment_type: 'pay',
      amount,
      currency_id: inv.currency_id,
      exchange_rate: invRate,
      payment_date: payload.payment_date || (await todayDb(client)),
      method,
      reference: payload.reference || null,
      external_reference: payload.external_reference || null,
      description: payload.description || `دفعة لمورد ${inv.invoice_number}`,
      voucher_number: voucherNumber,
      idempotency_key: payload.idempotency_key || null,
      status: 'draft',
      created_by: userId,
    });

    let updatedInv = inv;
    if (autoConfirm) {
      const lines = buildPaymentLines({
        accounts: { cashAccountId: source.cashAccountId, partyAccountId },
        amount: amountBase,
        direction: 'pay',
        reference: inv.invoice_number,
        description: `دفعة لمورد ${inv.invoice_number}`,
      });
      await postPaymentEffects(client, companyId, userId, payment, lines, `دفعة لمورد — ${inv.invoice_number}`);
      updatedInv = await Invoice.updatePaidAmount(client, inv.id);
    }

    const fullPayment = await Payment.findById(client, companyId, payment.id);
    await client.query('COMMIT');
    transactionStarted = false;

    return { payment: fullPayment, invoice: updatedInv };
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (_) {}
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 3) سند قبض/صرف يدوي (يدعم عميل / مورد / جهة أخرى + دورة الاعتماد)
// ═══════════════════════════════════════════════════════════════

const createManualPayment = async (companyId, userId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  let approvalOutcome = null;

  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    if (payload.idempotency_key) {
      const dup = await client.query(
        `SELECT id FROM payments WHERE company_id = $1 AND idempotency_key = $2`,
        [companyId, payload.idempotency_key]
      );
      if (dup.rowCount) {
        const p = await Payment.findById(client, companyId, dup.rows[0].id);
        await client.query('COMMIT');
        transactionStarted = false;
        return {
          payment: p,
          journal_entry_id: p.journal_entry_id,
          pending_approval: p.status === 'pending_approval',
          approval_request: null,
        };
      }
    }

    const {
      payment_type,
      amount,
      payment_date,
      method = 'cash',
      reference,
      external_reference,
      description,
      supplier_id,
      customer_id,
      counter_account_id,
      party_name,
      cash_account_id,
      cash_register_id,
      bank_account_id,
      cash_register_shift_id,
      user_branch_id,
      exchange_rate = 1,
      auto_confirm = true,
    } = payload;

    if (!description || !String(description).trim()) throw new ApiError(400, 'البيان مطلوب');
    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new ApiError(400, 'Amount must be > 0');
    if (!['receive', 'pay'].includes(payment_type)) throw new ApiError(400, 'Invalid payment_type');

    if (customer_id) {
      const c = await client.query(
        `SELECT id FROM customers WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [customer_id, companyId]
      );
      if (!c.rowCount) throw new ApiError(400, 'Customer not found or inactive');
    }
    if (supplier_id) {
      const s = await client.query(
        `SELECT id FROM suppliers WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [supplier_id, companyId]
      );
      if (!s.rowCount) throw new ApiError(400, 'Supplier not found or inactive');
    }
    if (!customer_id && !supplier_id && !counter_account_id) {
      throw new ApiError(400, 'يجب تحديد العميل أو المورد أو الحساب المحاسبي المقابل (counter_account_id)');
    }

    const partyAccountId = await resolvePartyAccountId(client, companyId, {
      partyType: payment_type === 'receive' ? 'customer' : 'supplier',
      counter_account_id,
    });

    const rate = Number(exchange_rate) > 0 ? Number(exchange_rate) : 1;
    const amountBase = round2(amt * rate);

    const source = await resolveCashOrBankSource(client, companyId, {
      method,
      cash_account_id: cash_account_id || null,
      cash_register_id: cash_register_id || null,
      bank_account_id: bank_account_id || null,
      cash_register_shift_id: cash_register_shift_id || null,
      user_branch_id: user_branch_id || null,
      direction: payment_type === 'receive' ? 'in' : 'out',
      amount: amt,
      amountBase,
      enforceBalance: Boolean(auto_confirm),
    });

    const voucherNumber = await generateVoucherNumber(client, companyId, payment_type);
    const currencyId = payload.currency_id || (await getCompanyBaseCurrencyId(client, companyId));
    const pDate = payment_date || (await todayDb(client));

    const payment = await Payment.create(client, companyId, {
      invoice_id: null,
      supplier_id: supplier_id || null,
      customer_id: customer_id || null,
      cash_register_id: source.cashRegisterId,
      bank_account_id: source.bankAccountId,
      cash_register_shift_id: source.shiftId,
      counter_account_id: partyAccountId,
      party_name: party_name || null,
      payment_type,
      amount: amt,
      currency_id: currencyId,
      exchange_rate: rate,
      payment_date: pDate,
      method,
      reference: reference || null,
      voucher_number: voucherNumber,
      external_reference: external_reference || null,
      description,
      idempotency_key: payload.idempotency_key || null,
      status: 'draft',
      created_by: userId,
    });

    let journalEntryId = null;

    if (auto_confirm) {
      approvalOutcome = await _submitPaymentToEngine(client, companyId, userId, payment);
      if (approvalOutcome.auto_approved) {
        const lines = buildPaymentLines({
          accounts: { cashAccountId: source.cashAccountId, partyAccountId },
          amount: amountBase,
          direction: payment_type === 'receive' ? 'receive' : 'pay',
          reference: description,
          description,
        });
        const effects = await postPaymentEffects(
          client,
          companyId,
          userId,
          payment,
          lines,
          `سند ${payment_type === 'receive' ? 'قبض' : 'صرف'} — ${description}`
        );
        journalEntryId = effects.journal_entry_id;
      }
    }

    const fullPayment = await Payment.findById(client, companyId, payment.id);
    await client.query('COMMIT');
    transactionStarted = false;

    if (approvalOutcome) {
      await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    }

    return {
      payment: fullPayment,
      journal_entry_id: journalEntryId,
      pending_approval: Boolean(approvalOutcome && !approvalOutcome.auto_approved),
      approval_request: approvalOutcome?.request || null,
    };
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (_) {}
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 4) دورة اعتماد وإلغاء السند (submit / approve / reject / confirm / cancel)
// ═══════════════════════════════════════════════════════════════

const submit = async (companyId, userId, id) => {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const r = await client.query(
      `SELECT * FROM payments WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!r.rowCount) throw new ApiError(404, 'السند غير موجود');
    const p = r.rows[0];
    if (!['draft', 'returned_for_edit'].includes(p.status)) {
      throw new ApiError(400, `لا يمكن إرسال سند في حالة "${p.status}"`);
    }

    await client.query(`UPDATE payments SET submitted_by = $1, submitted_at = NOW() WHERE id = $2`, [userId, id]);
    approvalOutcome = await _submitPaymentToEngine(client, companyId, userId, p);

    const full = await Payment.findById(client, companyId, id);
    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

const approve = async (companyId, userId, id) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const chk = await client.query(
      `SELECT approval_request_id FROM payments WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!chk.rowCount) throw new ApiError(404, 'السند غير موجود');
    if (chk.rows[0].approval_request_id) {
      throw new ApiError(400, 'هذا السند مرتبط بمحرك الموافقات المركزي — يجب اعتماده من مركز الموافقات');
    }

    const r = await client.query(
      `UPDATE payments SET status = 'approved', approved_by = $1, approved_at = NOW()
       WHERE id = $2 AND company_id = $3 AND status IN ('draft', 'pending_approval')
       RETURNING id`,
      [userId, id, companyId]
    );
    if (!r.rowCount) throw new ApiError(400, 'لا يمكن اعتماد السند في حالته الحالية');

    const p = await Payment.findById(client, companyId, id);
    await client.query('COMMIT');
    return p;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

const reject = async (companyId, userId, id, reason = null) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const chk = await client.query(
      `SELECT approval_request_id FROM payments WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!chk.rowCount) throw new ApiError(404, 'السند غير موجود');
    if (chk.rows[0].approval_request_id) {
      throw new ApiError(400, 'هذا السند مرتبط بمحرك الموافقات المركزي — يجب رفضه من مركز الموافقات');
    }

    const r = await client.query(
      `UPDATE payments SET status = 'rejected', cancel_reason = COALESCE($1, cancel_reason)
       WHERE id = $2 AND company_id = $3 AND status IN ('draft', 'pending_approval', 'approved')
       RETURNING id`,
      [reason, id, companyId]
    );
    if (!r.rowCount) throw new ApiError(400, 'لا يمكن رفض السند في حالته الحالية');

    const p = await Payment.findById(client, companyId, id);
    await client.query('COMMIT');
    return p;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

const confirm = async (companyId, userId, id) => {
  const client = await pool.connect();
  let started = false;
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    started = true;
    await setTenantContext(client, companyId, userId);

    const lock = await client.query(
      `SELECT * FROM payments WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'السند غير موجود');
    const payment = lock.rows[0];

    if (payment.status === 'pending_approval' || payment.status === 'returned_for_edit') {
      throw new ApiError(400, 'السند بانتظار الاعتماد في مركز الموافقات ولا يمكن ترحيله قبل الموافقة');
    }
    if (!['draft', 'approved'].includes(payment.status)) {
      throw new ApiError(400, `لا يمكن تأكيد سند في حالة "${payment.status}"`);
    }
    if (payment.journal_entry_id) {
      throw new ApiError(400, 'السند مرحّل مسبقاً');
    }

    // إذا كان مسودة، نتحقق إن كان يخضع لمسار موافقة نشط
    if (payment.status === 'draft') {
      approvalOutcome = await _submitPaymentToEngine(client, companyId, userId, payment);
      if (!approvalOutcome.auto_approved) {
        const pendingPay = await Payment.findById(client, companyId, id);
        await client.query('COMMIT');
        started = false;
        await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
        return pendingPay;
      }
    }

    const amountBase = round2(Number(payment.amount) * Number(payment.exchange_rate || 1));
    const isIn = payment.payment_type === 'receive';

    const source = await resolveCashOrBankSource(client, companyId, {
      method: payment.method || 'cash',
      cash_register_id: payment.cash_register_id,
      bank_account_id: payment.bank_account_id,
      cash_register_shift_id: payment.cash_register_shift_id,
      direction: isIn ? 'in' : 'out',
      amount: payment.amount,
      amountBase,
      enforceBalance: true,
    });

    if (source.shiftId && source.shiftId !== payment.cash_register_shift_id) {
      await client.query(`UPDATE payments SET cash_register_shift_id = $1 WHERE id = $2`, [source.shiftId, payment.id]);
      payment.cash_register_shift_id = source.shiftId;
    }

    const partyAccountId = payment.counter_account_id || await resolvePartyAccountId(client, companyId, {
      partyType: isIn ? 'customer' : 'supplier',
    });

    const lines = payment.payment_type === 'refund'
      ? buildRefundLines({ accounts: { cashAccountId: source.cashAccountId, partyAccountId }, amount: amountBase, reference: payment.voucher_number })
      : buildPaymentLines({
          accounts: { cashAccountId: source.cashAccountId, partyAccountId },
          amount: amountBase,
          direction: isIn ? 'receive' : 'pay',
          reference: payment.voucher_number,
          description: payment.description || payment.voucher_number,
        });

    await postPaymentEffects(
      client,
      companyId,
      userId,
      payment,
      lines,
      payment.description || `سند ${payment.voucher_number}`
    );

    if (payment.invoice_id) {
      await Invoice.updatePaidAmount(client, payment.invoice_id);
    }

    const full = await Payment.findById(client, companyId, id);
    await client.query('COMMIT');
    started = false;
    return full;
  } catch (err) {
    if (started) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
};

const cancel = async (companyId, userId, id, reason = null) => {
  const client = await pool.connect();
  let started = false;
  try {
    await client.query('BEGIN');
    started = true;
    await setTenantContext(client, companyId, userId);

    const payRes = await client.query(
      `SELECT * FROM payments WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    const payment = payRes.rows[0];
    if (!payment) throw new ApiError(404, 'Payment not found');
    if (payment.status === 'cancelled') throw new ApiError(400, 'السند ملغى مسبقاً');

    const refunds = await client.query(
      `SELECT 1 FROM payments WHERE refund_of_payment_id = $1 AND status <> 'cancelled' LIMIT 1`,
      [id]
    );
    if (refunds.rowCount) {
      throw new ApiError(400, 'لا يمكن إلغاء سند مرتبط بعمليات استرداد نشطة');
    }

    if (payment.status === 'confirmed') {
      const amountBase = round2(Number(payment.amount) * Number(payment.exchange_rate || 1));
      // إذا كان سند قبض مؤكداً، نتأكد أن إلغاءه لا يجعل الصندوق/البنك سالباً
      if (payment.payment_type === 'receive') {
        if (payment.cash_register_id) {
          const { currentBalance } = await CashRegister.lockAndGetBalance(client, companyId, payment.cash_register_id);
          if (currentBalance < amountBase - 0.01) {
            throw new ApiError(400, `لا يمكن إلغاء سند القبض لأن رصيد الصندوق (${currentBalance}) سيصبح سالباً`);
          }
        } else if (payment.bank_account_id) {
          const { currentBalance } = await BankAccount.lockAndGetBalance(client, companyId, payment.bank_account_id);
          if (currentBalance < Number(payment.amount) - 0.01) {
            throw new ApiError(400, `لا يمكن إلغاء سند القبض لأن رصيد البنك (${currentBalance}) سيصبح سالباً`);
          }
        }
      }

      if (payment.journal_entry_id) {
        const original = await JournalEntry.findById(companyId, payment.journal_entry_id, client);
        if (!original || !original.lines?.length) {
          throw new ApiError(409, 'تعذر العثور على القيد المحاسبي الأصلي للسند لعكسه');
        }
        const reversedLines = original.lines.map((l) => ({
          account_id: l.account_id,
          debit: Number(l.credit),
          credit: Number(l.debit),
          description: `إلغاء سند ${payment.voucher_number || ''} — ${l.description || ''}`,
        }));
        assertBalanced(reversedLines, 'في عكس السند');

        const reverse = await JournalEntry.create(client, companyId, {
          entry_date: await todayDb(client),
          description: `إلغاء سند ${payment.voucher_number || payment.id}`,
          source_type: 'adjustment',
          source_id: payment.id,
          created_by: userId,
          lines: reversedLines,
        });
        await verifyJournalEntry(client, reverse.id, 'في عكس السند');
        await JournalEntry.post(client, companyId, reverse.id, userId);
      }

      if (payment.bank_transaction_id) {
        const btxRes = await client.query(
          `SELECT * FROM bank_account_transactions WHERE id = $1 AND company_id = $2`,
          [payment.bank_transaction_id, companyId]
        );
        if (btxRes.rowCount && btxRes.rows[0].movement_stage !== 'reversed') {
          const btx = btxRes.rows[0];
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
            source_type: 'payment',
            source_id: payment.id,
            movement_stage: 'reversed',
            reversal_of_id: btx.id,
            status: 'posted',
            description: `عكس حركة سند ${payment.voucher_number || ''}`,
            created_by: userId,
            posted_by: userId,
          });
          // عكس جميع التوزيعات النشطة لهذا السند
          const allocations = await client.query(
            `SELECT id FROM payment_allocations
              WHERE payment_id = $1 AND company_id = $2 AND status = 'active'`,
            [id, companyId]
          );

          for (const alloc of allocations.rows) {
            await client.query(
              `SELECT public.fn_reverse_payment_allocation($1, $2, $3)`,
              [alloc.id, userId, `إلغاء السند ${payment.voucher_number}`]
            );
          }
          await client.query(
            `UPDATE bank_account_transactions SET movement_stage = 'reversed', cancelled_by = $1, cancelled_at = NOW() WHERE id = $2`,
            [userId, btx.id]
          );
        }
      }
    }

    if (payment.approval_request_id) {
      await client.query(
        `UPDATE approval_request_steps SET status = 'cancelled', is_active_step = FALSE
         WHERE request_id = $1 AND status IN ('pending', 'waiting')`,
        [payment.approval_request_id]
      );
      await client.query(
        `UPDATE approval_requests SET status = 'cancelled', final_decision_by = $1, final_decision_at = NOW(), final_comment = $2
         WHERE id = $3 AND status IN ('pending', 'returned_for_edit')`,
        [userId, reason, payment.approval_request_id]
      );
    }

    await client.query(
      `UPDATE payments
       SET status = 'cancelled', cancelled_by = $1, cancelled_at = NOW(), cancel_reason = $2
       WHERE id = $3 AND company_id = $4`,
      [userId, reason, id, companyId]
    );

   
    // استخدم:
    const affectedInvoices = await client.query(
      `SELECT DISTINCT invoice_id FROM payment_allocations
        WHERE payment_id = $1 AND company_id = $2 AND status = 'reversed'
        AND invoice_id IS NOT NULL`,
      [id, companyId]
    );
    for (const inv of affectedInvoices.rows) {
      await Invoice.updatePaidAmount(client, inv.invoice_id, companyId);
    }
    if (payment.invoice_id) {
      await Invoice.updatePaidAmount(client, payment.invoice_id, companyId);
    }

    const full = await Payment.findById(client, companyId, id);
    await client.query('COMMIT');
    started = false;
    return full;
  } catch (err) {
    if (started) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 5) استرداد نقدي لعميل (Refund)
// ═══════════════════════════════════════════════════════════════

const refundToCustomer = async (companyId, userId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const {
      customer_id,
      amount,
      return_id,
      method = 'cash',
      reference,
      cash_account_id,
      cash_register_id,
      bank_account_id,
      cash_register_shift_id,
      user_branch_id,
    } = payload;

    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new ApiError(400, 'Amount must be > 0');

    const cust = await client.query(
      `SELECT id FROM customers WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [customer_id, companyId]
    );
    if (!cust.rowCount) throw new ApiError(400, 'Customer not found or inactive');

    let returnRef = null;
    if (return_id) {
      const ret = await client.query(
        `SELECT id, return_number, total, status, customer_id
         FROM returns
         WHERE id = $1 AND company_id = $2 AND return_type = 'sale'`,
        [return_id, companyId]
      );
      if (!ret.rowCount) throw new ApiError(404, 'Return not found');
      returnRef = ret.rows[0];
      if (returnRef.customer_id !== customer_id) throw new ApiError(400, 'Return does not belong to this customer');
      if (returnRef.status !== 'confirmed') throw new ApiError(400, 'Return must be confirmed before refund');

      const refundedRes = await client.query(
        `SELECT COALESCE(SUM(amount), 0)::numeric AS refunded
         FROM payments
         WHERE company_id = $1 AND status = 'confirmed'
           AND refund_of_payment_id IS NULL
           AND payment_type = 'refund'
           AND notes LIKE '%' || $2 || '%'`,
        [companyId, returnRef.return_number]
      );
      const remainingReturn = round2(Number(returnRef.total) - Number(refundedRes.rows[0].refunded));
      if (amt > remainingReturn + 0.01) {
        throw new ApiError(400, `Refund amount (${amt}) exceeds remaining return balance (${remainingReturn})`);
      }
    }

    const credit = await Payment.getCustomerCredit(client, companyId, customer_id);
    if (amt > credit + 0.01) {
      throw new ApiError(400, `Refund amount (${amt}) exceeds customer credit (${credit})`);
    }

    const partyAccountId = await resolvePartyAccountId(client, companyId, { partyType: 'customer' });
    const source = await resolveCashOrBankSource(client, companyId, {
      method,
      cash_account_id: cash_account_id || null,
      cash_register_id: cash_register_id || null,
      bank_account_id: bank_account_id || null,
      cash_register_shift_id: cash_register_shift_id || null,
      user_branch_id: user_branch_id || null,
      direction: 'out',
      amount: amt,
      amountBase: amt,
      enforceBalance: true,
    });

    const voucherNumber = await generateVoucherNumber(client, companyId, 'pay');
    const currencyId = await getCompanyBaseCurrencyId(client, companyId);
    const pDate = payload.payment_date || (await todayDb(client));

    const payment = await Payment.create(client, companyId, {
      invoice_id: null,
      customer_id,
      cash_register_id: source.cashRegisterId,
      bank_account_id: source.bankAccountId,
      cash_register_shift_id: source.shiftId,
      counter_account_id: partyAccountId,
      payment_type: 'refund',
      amount: amt,
      currency_id: currencyId,
      payment_date: pDate,
      method,
      reference: reference || null,
      voucher_number: voucherNumber,
      description: returnRef ? `استرداد لمرتجع ${returnRef.return_number}` : 'استرداد لعميل',
      notes: returnRef ? `refund for return ${returnRef.return_number}` : null,
      status: 'draft',
      created_by: userId,
    });

    const lines = buildRefundLines({
      accounts: { cashAccountId: source.cashAccountId, partyAccountId },
      amount: amt,
      reference: returnRef ? returnRef.return_number : voucherNumber,
    });

    const effects = await postPaymentEffects(
      client,
      companyId,
      userId,
      payment,
      lines,
      `استرداد نقدي لعميل ${returnRef ? `— مرتجع ${returnRef.return_number}` : ''} (${voucherNumber})`
    );

    const fullPayment = await Payment.findById(client, companyId, payment.id);
    await client.query('COMMIT');
    transactionStarted = false;
    return { payment: fullPayment, journal_entry_id: effects.journal_entry_id };
  } catch (err) {
    if (transactionStarted) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 6) تخصيص رصيد دائن لعميل على فاتورة
// ═══════════════════════════════════════════════════════════════

const applyCreditToInvoice = async (companyId, userId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const { invoice_id, amount } = payload;
    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new ApiError(400, 'Amount must be > 0');

    const invRes = await client.query(
      `SELECT * FROM invoices WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [invoice_id, companyId]
    );
    const inv = invRes.rows[0];
    if (!inv) throw new ApiError(404, 'Invoice not found');
    if (inv.status === 'paid' || inv.status === 'cancelled') throw new ApiError(400, 'Invoice cannot receive credit');
    if (!inv.customer_id) throw new ApiError(400, 'Invoice has no customer');

    const remaining = round2(Number(inv.total) - Number(inv.paid_amount));
    if (amt > remaining + 0.01) throw new ApiError(400, `Amount exceeds remaining balance (${remaining})`);

    const credit = await Payment.getCustomerCredit(client, companyId, inv.customer_id);
    if (amt > credit + 0.01) throw new ApiError(400, `Amount (${amt}) exceeds customer credit (${credit})`);

    const partyAccountId = await resolvePartyAccountId(client, companyId, { partyType: 'customer' });
    const voucherNumber = await generateVoucherNumber(client, companyId, 'receive');
    const today = await todayDb(client);

    const payment = await Payment.create(client, companyId, {
      invoice_id,
      customer_id: inv.customer_id,
      counter_account_id: partyAccountId,
      payment_type: 'credit_apply',
      amount: amt,
      currency_id: inv.currency_id,
      payment_date: today,
      method: null,
      voucher_number: voucherNumber,
      description: `تخصيص رصيد — ${inv.invoice_number}`,
      status: 'draft',
      created_by: userId,
    });

    const lines = buildCreditApplyLines({
      accounts: { partyAccountId },
      amount: amt,
      reference: inv.invoice_number,
    });

    await postPaymentEffects(client, companyId, userId, payment, lines, `تخصيص رصيد - ${inv.invoice_number}`);
    const updatedInv = await Invoice.updatePaidAmount(client, invoice_id);
    const fullPayment = await Payment.findById(client, companyId, payment.id);

    await client.query('COMMIT');
    transactionStarted = false;
    return { payment: fullPayment, invoice: updatedInv };
  } catch (err) {
    if (transactionStarted) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// 7) حذف سند (المسودة/الملغى/المرفوض فقط؛ المؤكد يُلغى عبر cancel)
// ═══════════════════════════════════════════════════════════════

const remove = async (companyId, userId, id) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const payRes = await client.query(
      `SELECT id, status, journal_entry_id FROM payments WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    const payment = payRes.rows[0];
    if (!payment) throw new ApiError(404, 'Payment not found');

    if (payment.status === 'confirmed' || payment.journal_entry_id) {
      throw new ApiError(400, 'لا يمكن حذف سند مؤكد أو مرتبط بقيد محاسبي — استخدم الإلغاء (/cancel)');
    }

    await client.query(`DELETE FROM payments WHERE id = $1 AND company_id = $2`, [id, companyId]);

    await client.query('COMMIT');
    transactionStarted = false;
    return { id, deleted: true };
  } catch (err) {
    if (transactionStarted) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
};

module.exports = {
  createForInvoice,
  createForPurchaseInvoice,
  createManualPayment,
  submit,
  approve,
  reject,
  confirm,
  cancel,
  refundToCustomer,
  applyCreditToInvoice,
  remove,
};