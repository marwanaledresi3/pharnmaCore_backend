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
  requireActiveAccountsByRole, // ← محدّث
  verifyJournalEntry,
  buildPaymentLines,
  buildRefundLines,
  buildCreditApplyLines,
} = require('./journalHelper');
const { setTenantContext, todayDb } = require('./treasury/treasuryHelper');
const approvalEngine = require('./approvals/approvalEngineService');
const { resolveAccount } = require('./accountResolver'); // ← جديد

// ═══════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════

/**
 * تحديد الحساب المحاسبي للطرف (عميل/مورد) مع دعم الحسابات المخصصة
 */
async function resolvePartyAccountId(client, companyId, {
  partyType, // 'customer' | 'supplier'
  entityId = null, // ← جديد: معرف العميل أو المورد
  counter_account_id = null,
}) {
  // 1. إذا تم تمرير حساب محاسبي محدد، نتحقق منه أولاً
  if (counter_account_id) {
    const chk = await client.query(
      `SELECT id FROM chart_of_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [counter_account_id, companyId]
    );
    if (!chk.rowCount) throw new ApiError(400, 'الحساب المحاسبي المقابل غير موجود أو غير نشط');
    return counter_account_id;
  }

  // 2. استخدام accountResolver مع دعم الحسابات المخصصة
  const roleKey = partyType === 'customer' ? 'ACCOUNTS_RECEIVABLE' : 'ACCOUNTS_PAYABLE';
  const entity = entityId ? { type: partyType, id: entityId } : null;

  return await resolveAccount(client, companyId, roleKey, entity);
}

/**
 * تحديد مصدر النقد/البنك مع دعم الحسابات المخصصة
 */
async function resolveCashOrBankSource(client, companyId, {
  method,
  cash_account_id = null,
  cash_register_id = null,
  bank_account_id = null,
  cash_register_shift_id = null,
  userId,
  direction,
  amount,
  amountBase,
  enforceBalance = false,
}) {
  // 1. إذا كان نقدًا + صندوق محدد
  if (method === 'cash' && cash_register_id) {
    const cr = await client.query(
      `SELECT id, account_id, opening_balance
       FROM cash_registers
       WHERE id = $1 AND company_id = $2 AND is_active = TRUE
       FOR UPDATE`,
      [cash_register_id, companyId]
    );
    if (!cr.rowCount) throw new ApiError(400, 'الصندوق غير موجود أو غير نشط');

    // فتح وردية إن لم تكن موجودة
    let shiftId = cash_register_shift_id;
    if (!shiftId) {
      const openShift = await client.query(
        `SELECT id FROM cash_register_shifts
         WHERE cash_register_id = $1 AND company_id = $2 AND status = 'open'
         LIMIT 1`,
        [cash_register_id, companyId]
      );
      if (openShift.rowCount) {
        shiftId = openShift.rows[0].id;
      } else {
        const balanceRes = await client.query(
          `SELECT current_balance
           FROM v_cash_register_balances
           WHERE cash_register_id = $1`,
          [cash_register_id]
        );
        const shiftNumber = await NumberingService.next(client, companyId, 'cash_shift', {
          prefix: 'SHF-',
          pad: 5,
        });
        const newShift = await CashRegisterShift.create(client, companyId, {
          cash_register_id,
          shift_number: shiftNumber,
          opened_by: userId,
          opening_balance: round2(
            balanceRes.rows[0]?.current_balance ?? cr.rows[0].opening_balance ?? 0
          ),
        });
        shiftId = newShift.id;
      }
    }

    if (enforceBalance && direction === 'out') {
      const bal = await CashRegister.getBalance(client, companyId, cash_register_id);
      if (bal < amount) throw new ApiError(400, `رصيد الصندوق (${bal}) لا يكفي للصرف (${amount})`);
    }

    return {
      cashAccountId: cr.rows[0].account_id,
      cashRegisterId: cash_register_id,
      bankAccountId: null,
      shiftId,
    };
  }

  // 2. إذا كان نقدًا بدون صندوق محدد → الصندوق الرئيسي
  if (method === 'cash') {
    const cashAccountId = await resolveAccount(client, companyId, 'CASH_MAIN');
    return { cashAccountId, cashRegisterId: null, bankAccountId: null, shiftId: null };
  }

  // 3. إذا كان بنكًا محددًا
  if (method === 'bank' && bank_account_id) {
    const ba = await client.query(
      `SELECT id, account_id, branch_id FROM bank_accounts WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [bank_account_id, companyId]
    );
    if (!ba.rowCount) throw new ApiError(400, 'الحساب البنكي غير موجود أو غير نشط');

    if (enforceBalance && direction === 'out') {
      const bal = await BankAccount.getBalance(client, companyId, bank_account_id);
      if (bal < amount) throw new ApiError(400, `رصيد البنك (${bal}) لا يكفي للصرف (${amount})`);
    }

    return {
      cashAccountId: ba.rows[0].account_id,
      cashRegisterId: null,
      bankAccountId: bank_account_id,
      shiftId: null,
    };
  }

  // 4. Fallback: الحساب البنكي الافتراضي عبر accountResolver
  const bankAccountId = await resolveAccount(client, companyId, 'BANK_DEFAULT');
  return { cashAccountId: bankAccountId, cashRegisterId: null, bankAccountId: null, shiftId: null };
}

async function getInvoiceRate(client, invoiceId, companyId) {
  const r = await client.query(
    `SELECT exchange_rate FROM invoices WHERE id = $1 AND company_id = $2`,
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
    `UPDATE payments SET status = 'confirmed', journal_entry_id = $1, bank_transaction_id = COALESCE($2, bank_transaction_id), confirmed_by = $3, confirmed_at = NOW() WHERE id = $4 AND company_id = $5`,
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
    // =====================================================
    // 1. بدء المعاملة وضبط سياق الشركة
    // =====================================================
    await client.query('BEGIN');
    transactionStarted = true;

    await setTenantContext(client, companyId, userId);

    // =====================================================
    // 2. استخراج البيانات
    // =====================================================
    const {
      invoice_id,
      amount,
      payment_date,
      method = 'cash',
      reference,
      external_reference,
      description,
      cash_account_id,
      cash_register_id,
      bank_account_id,
      cash_register_shift_id,
      exchange_rate,
      autoConfirm = true,
      idempotency_key,
    } = payload;

    // =====================================================
    // 3. التحقق من الفاتورة
    // =====================================================
    const inv = await Invoice.findById(
      client,
      companyId,
      invoice_id
    );

    if (!inv) {
      throw new ApiError(404, 'Invoice not found');
    }

    if (
      inv.invoice_type !== 'sale' &&
      inv.invoice_type !== 'sales'
    ) {
      throw new ApiError(400, 'Invoice is not a sales invoice');
    }

    if (inv.status === 'cancelled') {
      throw new ApiError(400, 'Invoice is cancelled');
    }

    // =====================================================
    // 4. التحقق من المبلغ
    // =====================================================
    const amt = round2(Number(amount));

    if (!Number.isFinite(amt) || amt <= 0) {
      throw new ApiError(400, 'Amount must be > 0');
    }

    // لا نعتمد على Boolean("false") لأنها ترجع true
    const shouldAutoConfirm = autoConfirm === true;

    // =====================================================
    // 5. تحديد سعر الصرف
    // =====================================================
    const requestedRate = Number(exchange_rate);

    const invRate =
      Number.isFinite(requestedRate) && requestedRate > 0
        ? requestedRate
        : Number(inv.exchange_rate || 1);

    if (!Number.isFinite(invRate) || invRate <= 0) {
      throw new ApiError(400, 'Invalid exchange rate');
    }

    const amountBase = round2(amt * invRate);

    // =====================================================
    // 6. تحديد مصدر استلام المبلغ
    // =====================================================
    const source = await resolveCashOrBankSource(
      client,
      companyId,
      {
        method,
        cash_account_id: cash_account_id || null,
        cash_register_id: cash_register_id || null,
        bank_account_id: bank_account_id || null,
        cash_register_shift_id: cash_register_shift_id || null,
        userId,

        direction: 'in',
        amount: amt,
        amountBase,

        enforceBalance: shouldAutoConfirm,
      }
    );

    // =====================================================
    // 7. تحديد حساب العميل
    // =====================================================
    const partyAccountId = await resolvePartyAccountId(
      client,
      companyId,
      {
        partyType: 'customer',
        entityId: inv.customer_id,
      }
    );

    // =====================================================
    // 8. إنشاء رقم سند القبض
    // =====================================================
    const voucherNumber = await generateVoucherNumber(
      client,
      companyId,
      'receive'
    );

    // =====================================================
    // 9. إنشاء سجل الدفعة
    // =====================================================
    const payment = await Payment.create(
      client,
      companyId,
      {
        invoice_id: inv.id,
        customer_id: inv.customer_id || null,

        cash_register_id: source.cashRegisterId,
        bank_account_id: source.bankAccountId,
        cash_register_shift_id: source.shiftId,

        counter_account_id: partyAccountId,

        payment_type: 'receive',

        amount: amt,
        currency_id: inv.currency_id,
        exchange_rate: invRate,

        payment_date:
          payment_date || (await todayDb(client)),

        method,

        reference: reference || null,
        external_reference: external_reference || null,

        description:
          description || `دفعة فاتورة ${inv.invoice_number}`,

        voucher_number: voucherNumber,
        idempotency_key: idempotency_key || null,

        status: 'draft',
        created_by: userId,
      }
    );

    // =====================================================
    // 10. اعتماد الدفعة وترحيل آثارها المحاسبية
    // =====================================================
    let updatedInv = inv;

    if (shouldAutoConfirm) {
      const lines = buildPaymentLines({
        accounts: {
          cashAccountId: source.cashAccountId,
          partyAccountId,
        },

        amount: amountBase,
        direction: 'receive',

        reference: inv.invoice_number,

        description:
          description || `دفعة فاتورة ${inv.invoice_number}`,
      });

      // ترحيل القيد وتحديث حركة الصندوق أو البنك
      await postPaymentEffects(
        client,
        companyId,
        userId,
        payment,
        lines,
        description || `دفعة فاتورة ${inv.invoice_number}`
      );

      // تحديث المبلغ المدفوع في الفاتورة
      updatedInv = await Invoice.updatePaidAmount(
        client,
        inv.id
      );
    }

    // =====================================================
    // 11. جلب بيانات الدفعة النهائية
    // =====================================================
    const fullPayment = await Payment.findById(
      client,
      companyId,
      payment.id
    );

    // =====================================================
    // 12. تأكيد المعاملة
    // =====================================================
    await client.query('COMMIT');
    transactionStarted = false;

    // =====================================================
    // 13. إرسال إشعار بعد نجاح المعاملة
    // =====================================================
    try {
      const notifyClient = await pool.connect();

      try {
        await setTenantContext(
          notifyClient,
          companyId,
          userId
        );

        await Notification.create(
          notifyClient,
          companyId,
          {
            type: 'payment_received',

            title:
              `تم استلام دفعة — ${inv.invoice_number}`,

            body:
              `المبلغ: ${amt} — ${description || ''}`,

            entity_type: 'payment',
            entity_id: payment.id,

            cash_register_id: source.cashRegisterId,
            bank_account_id: source.bankAccountId,

            amount: amt,
          },
          {
            referenceType: 'payment',
            referenceId: payment.id,
            uniqueKey: `payment_received:${payment.id}`,
          }
        );

      } finally {
        notifyClient.release();
      }

    } catch (notificationError) {
      console.error(
        '[payment] notification failed:',
        notificationError.message
      );
    }

    // =====================================================
    // 14. إرجاع النتيجة
    // =====================================================
    return {
      payment: fullPayment,
      invoice: updatedInv,
    };

  } catch (err) {

    // =====================================================
    // 15. التراجع عند حدوث خطأ
    // =====================================================
    if (transactionStarted) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        console.error(
          '[payment] rollback failed:',
          rollbackError.message
        );
      }
    }

    throw err;

  } finally {

    // =====================================================
    // 16. تحرير الاتصال
    // =====================================================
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

    const {
      invoice_id,
      amount,
      payment_date,
      method = 'cash',
      reference,
      external_reference,
      description,
      cash_account_id,
      cash_register_id,
      bank_account_id,
      cash_register_shift_id,
      exchange_rate,
      autoConfirm = true,
    } = payload;

    const inv = await Invoice.findById(client, companyId, invoice_id);
    if (!inv) throw new ApiError(404, 'Invoice not found');
    if (inv.invoice_type !== 'purchase' && inv.invoice_type !== 'purchases') {
      throw new ApiError(400, 'Invoice is not a purchase invoice');
    }
    if (inv.status === 'cancelled') throw new ApiError(400, 'Invoice is cancelled');

    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new ApiError(400, 'Amount must be > 0');

    const invRate = Number(exchange_rate) > 0 ? Number(exchange_rate) : Number(inv.exchange_rate || 1);
    const amountBase = round2(amt * invRate);

    const source = await resolveCashOrBankSource(client, companyId, {
      method,
      cash_account_id: cash_account_id || null,
      cash_register_id: cash_register_id || null,
      bank_account_id: bank_account_id || null,
      cash_register_shift_id: cash_register_shift_id || null,
      userId,
      direction: 'out',
      amount: amt,
      amountBase,
      enforceBalance: Boolean(autoConfirm),
    });

    const partyAccountId = await resolvePartyAccountId(client, companyId, {
      partyType: 'supplier',
      entityId: inv.supplier_id, // ← تم إضافة entityId
    });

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

    const partyAccountId = await resolvePartyAccountId(client, companyId, {
      partyType: payment_type === 'receive' ? 'customer' : 'supplier',
      entityId: payment_type === 'receive' ? customer_id : supplier_id, // ← تم إضافة entityId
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
      userId,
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

const reject = async (companyId, userId, id, reason) => {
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
      userId,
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
      entityId: isIn ? payment.customer_id : payment.supplier_id, // ← تم إضافة entityId
    });

    const lines = payment.payment_type === 'refund'
      ? buildRefundLines({ accounts: { cashAccountId: source.cashAccountId, partyAccountId }, amount: amountBase, direction: 'out', reference: payment.voucher_number, description: payment.description })
      : buildPaymentLines({ accounts: { cashAccountId: source.cashAccountId, partyAccountId }, amount: amountBase, direction: isIn ? 'receive' : 'pay', reference: payment.voucher_number, description: payment.description });

    const effects = await postPaymentEffects(
      client,
      companyId,
      userId,
      payment,
      lines,
      `تأكيد سند ${isIn ? 'قبض' : 'صرف'} — ${payment.description || payment.voucher_number}`
    );

    const full = await Payment.findById(client, companyId, id);
    await client.query('COMMIT');
    started = false;

    if (approvalOutcome) {
      await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    }

    return { ...full, journal_entry_id: effects.journal_entry_id };
  } catch (err) {
    if (started) try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
};

const cancel = async (companyId, userId, id, reason) => {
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
      // عكس القيد المحاسبي
      if (payment.journal_entry_id) {
        const original = await JournalEntry.findById(companyId, payment.journal_entry_id, client);
        const reversedLines = (original.lines || []).map((l) => ({
          account_id: l.account_id,
          cost_center_id: l.cost_center_id || null,
          debit: Number(l.credit) || 0,
          credit: Number(l.debit) || 0,
          description: `عكس — ${l.description || ''}`,
        }));
        assertBalanced(reversedLines, 'في عكس السند');

        const reverse = await JournalEntry.create(client, companyId, {
          entry_date: await todayDb(client),
          description: `عكس سند ${payment.voucher_number || ''}`,
          source_type: 'adjustment',
          source_id: payment.id,
          created_by: userId,
          lines: reversedLines,
        });
        await verifyJournalEntry(client, reverse.id, 'في عكس السند');
        await JournalEntry.post(client, companyId, reverse.id, userId);
      }

      // عكس الحركة البنكية
      if (payment.bank_transaction_id) {
        const btx = await client.query(`SELECT * FROM bank_transactions WHERE id = $1`, [payment.bank_transaction_id]);
        if (btx.rowCount) {
          const txNum = await NumberingService.next(client, companyId, 'bank_transaction', {
            prefix: 'BNK-',
            pad: 5,
          });
          await BankTransaction.create(client, companyId, {
            bank_account_id: payment.bank_account_id,
            transaction_number: txNum,
            transaction_date: await todayDb(client),
            transaction_type: btx.rows[0].transaction_type === 'receipt' ? 'payment' : 'receipt',
            direction: btx.rows[0].direction === 'in' ? 'out' : 'in',
            amount: payment.amount,
            currency_id: payment.currency_id,
            exchange_rate: payment.exchange_rate || 1,
            counter_account_id: payment.counter_account_id || null,
            source_type: 'adjustment',
            source_id: payment.id,
            movement_stage: 'reversed',
            reversal_of_id: btx.rows[0].id,
            status: 'posted',
            description: `عكس حركة سند ${payment.voucher_number || ''}`,
            created_by: userId,
            posted_by: userId,
          });
        }
      }

      // عكس جميع التوزيعات النشطة لهذا السند
      const allocations = await client.query(
        `SELECT id FROM payment_allocations WHERE payment_id = $1 AND company_id = $2 AND status = 'active'`,
        [id, companyId]
      );
      for (const alloc of allocations.rows) {
        await client.query(
          `UPDATE payment_allocations SET status = 'reversed', reversed_by = $1, reversed_at = NOW(), reversal_reason = $2 WHERE id = $3`,
          [userId, reason || 'إلغاء السند', alloc.id]
        );
        // تحديث الفاتورة المتأثرة
        const allocData = await client.query(`SELECT invoice_id, allocated_amount FROM payment_allocations WHERE id = $1`, [alloc.id]);
        if (allocData.rowCount && allocData.rows[0].invoice_id) {
          await Invoice.updatePaidAmount(client, allocData.rows[0].invoice_id, companyId);
        }
      }
    }

    // إلغاء طلب الموافقة إن وُجد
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
      `UPDATE payments SET status = 'cancelled', cancelled_by = $1, cancelled_at = NOW(), cancel_reason = $2
       WHERE id = $3 AND company_id = $4`,
      [userId, reason, id, companyId]
    );

    // تحديث الفواتير المتأثرة
    const affectedInvoices = await client.query(
      `SELECT DISTINCT invoice_id FROM payment_allocations
       WHERE payment_id = $1 AND company_id = $2 AND status = 'reversed' AND invoice_id IS NOT NULL`,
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
      payment_date,
      method = 'cash',
      reference,
      description,
      return_ref,
      cash_account_id,
      cash_register_id,
      bank_account_id,
      cash_register_shift_id,
      auto_confirm = true,
    } = payload;

    if (!customer_id) throw new ApiError(400, 'Customer is required for refund');
    const c = await client.query(
      `SELECT id FROM customers WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [customer_id, companyId]
    );
    if (!c.rowCount) throw new ApiError(400, 'Customer not found or inactive');

    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new ApiError(400, 'Amount must be > 0');

    // التحقق من رصيد العميل
    const credit = await Payment.getCustomerCredit(client, companyId, customer_id);
    if (amt > credit + 0.01) {
      throw new ApiError(400, `Refund amount (${amt}) exceeds customer credit (${credit})`);
    }

    // التحقق من المرتجع إن وُجد
    let returnRef = null;
    if (return_ref) {
      returnRef = await client.query(
        `SELECT * FROM customer_returns WHERE return_number = $1 AND company_id = $2 AND status = 'approved' LIMIT 1`,
        [return_ref, companyId]
      );
      if (!returnRef.rowCount) throw new ApiError(404, 'Return reference not found or not approved');
      returnRef = returnRef.rows[0];

      const refundedRes = await client.query(
        `SELECT COALESCE(SUM(amount), 0) AS refunded FROM payments
         WHERE company_id = $1 AND customer_id = $2 AND payment_type = 'refund'
         AND notes LIKE '%'|| $3|| '%'`,
        [companyId, customer_id, returnRef.return_number]
      );
      const remainingReturn = round2(Number(returnRef.total) - Number(refundedRes.rows[0].refunded));
      if (amt > remainingReturn + 0.01) {
        throw new ApiError(400, `Refund amount (${amt}) exceeds remaining return balance (${remainingReturn})`);
      }
    }

    const source = await resolveCashOrBankSource(client, companyId, {
      method,
      cash_account_id: cash_account_id || null,
      cash_register_id: cash_register_id || null,
      bank_account_id: bank_account_id || null,
      cash_register_shift_id: cash_register_shift_id || null,
      userId,
      direction: 'out',
      amount: amt,
      amountBase: amt,
      enforceBalance: Boolean(auto_confirm),
    });

    const partyAccountId = await resolvePartyAccountId(client, companyId, {
      partyType: 'customer',
      entityId: customer_id, // ← تم إضافة entityId
    });

    const voucherNumber = await generateVoucherNumber(client, companyId, 'pay');
    const currencyId = payload.currency_id || (await getCompanyBaseCurrencyId(client, companyId));
    const pDate = payment_date || (await todayDb(client));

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
      description: returnRef ? `استرداد لمرتجع ${returnRef.return_number}` : (description || 'استرداد نقدي لعميل'),
      notes: returnRef ? returnRef.return_number : null,
      status: 'draft',
      created_by: userId,
    });

    let effects = null;
    if (auto_confirm) {
      const lines = buildRefundLines({
        accounts: { cashAccountId: source.cashAccountId, partyAccountId },
        amount: amt,
        direction: 'out',
        reference: voucherNumber,
        description: payment.description,
      });
      effects = await postPaymentEffects(
        client,
        companyId,
        userId,
        payment,
        lines,
        `استرداد نقدي لعميل ${returnRef ? `— مرتجع ${returnRef.return_number}` : ''} (${voucherNumber})`
      );
    }

    const fullPayment = await Payment.findById(client, companyId, payment.id);
    await client.query('COMMIT');
    transactionStarted = false;
    return { payment: fullPayment, journal_entry_id: effects?.journal_entry_id };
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
    if (!invoice_id) throw new ApiError(400, 'invoice_id is required');

    const inv = await Invoice.findById(client, companyId, invoice_id);
    if (!inv) throw new ApiError(404, 'Invoice not found');
    if (inv.invoice_type !== 'sale' && inv.invoice_type !== 'sales') {
      throw new ApiError(400, 'Invoice is not a sales invoice');
    }

    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) throw new ApiError(400, 'Amount must be > 0');

    const credit = await Payment.getCustomerCredit(client, companyId, inv.customer_id);
    if (amt > credit + 0.01) {
      throw new ApiError(400, `Apply amount (${amt}) exceeds customer credit (${credit})`);
    }

    const partyAccountId = await resolvePartyAccountId(client, companyId, {
      partyType: 'customer',
      entityId: inv.customer_id, // ← تم إضافة entityId
    });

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
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (_) {}
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// Exports
// ═══════════════════════════════════════════════════════════════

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