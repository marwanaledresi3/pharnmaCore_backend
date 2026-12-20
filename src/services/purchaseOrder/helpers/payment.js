// services/purchaseOrder/helpers/payment.js
const ApiError = require('../../../errors/ApiError');
const JournalEntry = require('../../../models/JournalEntry');
const BankTransaction = require('../../../models/BankTransaction');
const NumberingService = require('../../numberingService');
const { getBuyerAccounts, getSupplierAccounts, getCashAccount } = require('./accounts');
const { ensureCustomer } = require('./customers');
const { setTenantContext, todayDb } = require('../../treasury/treasuryHelper');
const { assertBalanced } = require('./journal');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const PAYMENT_TYPES = ['cash', 'credit', 'partial'];
const PAYMENT_METHODS = ['cash', 'bank', 'cheque', 'card', 'wallet', 'other'];

function normalizePaymentTableMethod(method) {
  const m = String(method || 'cash').toLowerCase();
  if (m === 'cheque') return 'cheque';
  if (['bank', 'card', 'wallet'].includes(m)) return 'bank';
  return 'cash';
}

function validatePaymentType(payload) {
  const payment_type = payload.payment_type || 'credit';
  if (!PAYMENT_TYPES.includes(payment_type)) {
    throw new ApiError(400, `payment_type must be one of: ${PAYMENT_TYPES.join(', ')}`);
  }

  const payment_terms_days =
    payload.payment_terms_days != null ? Math.max(0, Number(payload.payment_terms_days)) : 30;
  if (!Number.isFinite(payment_terms_days)) throw new ApiError(400, 'payment_terms_days must be a number');

  const payment_method = payload.payment_method || null;
  if (payment_method && !PAYMENT_METHODS.includes(payment_method)) {
    throw new ApiError(400, `payment_method must be one of: ${PAYMENT_METHODS.join(', ')}`);
  }

  if ((payment_type === 'cash' || payment_type === 'partial') && !payment_method) {
    throw new ApiError(400, 'payment_method is required for cash/partial payments');
  }

  let paid_amount_input = null;
  if (payment_type === 'partial') {
    paid_amount_input = Number(payload.paid_amount);
    if (!Number.isFinite(paid_amount_input) || paid_amount_input <= 0) {
      throw new ApiError(400, 'paid_amount must be > 0 for partial payment');
    }
  }

  return { payment_type, payment_method, payment_terms_days, paid_amount_input };
}

function computePaymentAmounts(payment, total, orderDate) {
  const { payment_type, payment_method, payment_terms_days, paid_amount_input } = payment;
  const isoBase = String(orderDate).slice(0, 10);
  const base = new Date(`${isoBase}T00:00:00Z`);
  if (Number.isNaN(base.getTime())) throw new ApiError(400, 'Invalid orderDate');

  const totalNum = round2(Number(total) || 0);
  if (!Number.isFinite(totalNum) || totalNum < 0) throw new ApiError(400, 'Invalid total');

  let due_date = null;
  let paid_amount = 0;
  let paid_at = null;

  if (payment_type === 'cash') {
    due_date = isoBase;
    paid_amount = totalNum;
    paid_at = new Date().toISOString();
  } else if (payment_type === 'credit') {
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() + payment_terms_days);
    due_date = d.toISOString().slice(0, 10);
    paid_amount = 0;
  } else if (payment_type === 'partial') {
    if (paid_amount_input >= totalNum) {
      throw new ApiError(
        400,
        `paid_amount (${paid_amount_input}) must be less than total (${totalNum}) for partial payment. Use payment_type='cash' to pay the full amount.`
      );
    }
    const d = new Date(base);
    d.setUTCDate(d.getUTCDate() + payment_terms_days);
    due_date = d.toISOString().slice(0, 10);
    paid_amount = round2(paid_amount_input);
    paid_at = new Date().toISOString();
  }

  return { payment_type, payment_method, payment_terms_days, due_date, paid_amount, paid_at };
}

async function handlePayment(client, {
  order,
  companyId,
  userId,
  supplierCompanyId,
  salesInvoiceId,
  purchaseInvoiceId,
}) {
  const type = order.payment_type || 'credit';
  const rate = Number(order.exchange_rate) > 0 ? Number(order.exchange_rate) : 1;
  const totalOriginal = round2(Number(order.total) || 0);
  const totalBase = round2(totalOriginal * rate);

  if (type === 'credit') {
    return { type, paid_amount: 0, paid_amount_original: 0, paid_at: null, payment_id: null };
  }

  let paidAmountOriginal = 0;
  let paidAmountBase = 0;

  if (type === 'cash') {
    paidAmountOriginal = totalOriginal;
    paidAmountBase = totalBase;
  } else if (type === 'partial') {
    paidAmountOriginal = round2(Number(order.paid_amount) || 0);
    paidAmountBase = round2(paidAmountOriginal * rate);
  }

  if (paidAmountOriginal <= 0 || paidAmountBase <= 0) {
    return { type, paid_amount: 0, paid_amount_original: 0, paid_at: null, payment_id: null };
  }

  if (paidAmountBase > totalBase + 0.01) {
    throw new ApiError(500, `paidAmountBase (${paidAmountBase}) exceeds totalBase (${totalBase})`);
  }

  const rawMethod = order.payment_method || 'cash';
  const tableMethod = normalizePaymentTableMethod(rawMethod);
  const entryDate = await todayDb(client);

  await setTenantContext(client, companyId, userId);

  const buyerCashInfo = await getCashAccount(
    client,
    companyId,
    rawMethod,
    order.cash_register_id || null,
    null,
    {
      direction: 'out',
      amount: paidAmountOriginal,
      amountBase: paidAmountBase,
      requireBankAccount: true,
    }
  );

  const buyerAccounts = await getBuyerAccounts(client, companyId);
  const buyerEntryId = await createCashPaymentJournal(client, {
    companyId,
    userId,
    entryDate,
    amount: paidAmountBase,
    partyAccountId: buyerAccounts.ACCOUNTS_PAYABLE,
    cashAccountId: buyerCashInfo.accountId,
    cashLabel: buyerCashInfo.label,
    description: `دفعة أمر شراء ${order.order_number}`,
    isOutgoing: true,
    sourceType: 'purchase_payment',
    sourceId: order.id,
  });

  const buyerVoucher = await NumberingService.next(client, companyId, 'payment_voucher', {
    prefix: 'PAY-',
    pad: 5,
  });

  const buyerPayment = await client.query(
    `INSERT INTO payments
       (company_id, payment_type, amount, currency_id, exchange_rate, payment_date, method,
        reference, created_by, voucher_number, supplier_id, invoice_id,
        cash_register_id, bank_account_id, cash_register_shift_id, counter_account_id,
        journal_entry_id, status, confirmed_by, confirmed_at)
     VALUES ($1,'pay',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'confirmed',$8,NOW())
     RETURNING id`,
    [
      companyId,
      paidAmountOriginal,
      order.currency_id,
      rate,
      entryDate,
      tableMethod,
      order.order_number,
      userId,
      buyerVoucher,
      order.supplier_id,
      purchaseInvoiceId || null,
      buyerCashInfo.cashRegisterId,
      buyerCashInfo.bankAccountId,
      buyerCashInfo.shiftId,
      buyerAccounts.ACCOUNTS_PAYABLE,
      buyerEntryId,
    ]
  );
  const paymentId = buyerPayment.rows[0].id;

  if (buyerCashInfo.bankAccountId) {
    const txNum = await NumberingService.next(client, companyId, 'bank_transaction', {
      prefix: 'BNK-',
      pad: 5,
    });
    const bat = await BankTransaction.create(client, companyId, {
      bank_account_id: buyerCashInfo.bankAccountId,
      transaction_number: txNum,
      transaction_date: entryDate,
      transaction_type: 'payment',
      direction: 'out',
      amount: paidAmountOriginal,
      currency_id: order.currency_id,
      exchange_rate: rate,
      counter_account_id: buyerAccounts.ACCOUNTS_PAYABLE,
      source_type: 'payment',
      source_id: paymentId,
      movement_stage: 'cleared',
      reference_number: order.order_number,
      journal_entry_id: buyerEntryId,
      status: 'posted',
      description: `دفعة أمر شراء ${order.order_number}`,
      created_by: userId,
      posted_by: userId,
    });
    await client.query(`UPDATE payments SET bank_transaction_id = $1 WHERE id = $2`, [bat.id, paymentId]);
  }

  if (purchaseInvoiceId) {
    await updateInvoicePaidAmount(client, { invoiceId: purchaseInvoiceId, paidAmountOriginal });
  }

  if (supplierCompanyId) {
    try {
      await setTenantContext(client, supplierCompanyId, userId);

      const supplierCashInfo = await getCashAccount(
        client,
        supplierCompanyId,
        rawMethod,
        null,
        null,
        {
          direction: 'in',
          amount: paidAmountOriginal,
          amountBase: paidAmountBase,
          requireBankAccount: true,
        }
      );

      const customerId = await ensureCustomer(client, {
        supplierCompanyId,
        buyerCompanyId: order.company_id,
      });

      const supplierAccounts = await getSupplierAccounts(client, supplierCompanyId);
      const supplierEntryId = await createCashPaymentJournal(client, {
        companyId: supplierCompanyId,
        userId,
        entryDate,
        amount: paidAmountBase,
        partyAccountId: supplierAccounts.ACCOUNTS_RECEIVABLE,
        cashAccountId: supplierCashInfo.accountId,
        cashLabel: supplierCashInfo.label,
        description: `دفعة واردة لأمر شراء ${order.order_number}`,
        isOutgoing: false,
        sourceType: 'sales_payment',
        sourceId: order.id,
      });

      const supplierVoucher = await NumberingService.next(client, supplierCompanyId, 'payment_receipt', {
        prefix: 'REC-',
        pad: 5,
      });

      const supplierPayment = await client.query(
        `INSERT INTO payments
           (company_id, payment_type, amount, currency_id, exchange_rate, payment_date, method,
            reference, created_by, voucher_number, customer_id, invoice_id,
            cash_register_id, bank_account_id, cash_register_shift_id, counter_account_id,
            journal_entry_id, status, confirmed_by, confirmed_at)
         VALUES ($1,'receive',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'confirmed',$8,NOW())
         RETURNING id`,
        [
          supplierCompanyId,
          paidAmountOriginal,
          order.currency_id,
          rate,
          entryDate,
          tableMethod,
          order.order_number,
          userId,
          supplierVoucher,
          customerId,
          salesInvoiceId || null,
          supplierCashInfo.cashRegisterId,
          supplierCashInfo.bankAccountId,
          supplierCashInfo.shiftId,
          supplierAccounts.ACCOUNTS_RECEIVABLE,
          supplierEntryId,
        ]
      );
      const supplierPaymentId = supplierPayment.rows[0].id;

      if (supplierCashInfo.bankAccountId) {
        const txNum = await NumberingService.next(client, supplierCompanyId, 'bank_transaction', {
          prefix: 'BNK-',
          pad: 5,
        });
        const bat = await BankTransaction.create(client, supplierCompanyId, {
          bank_account_id: supplierCashInfo.bankAccountId,
          transaction_number: txNum,
          transaction_date: entryDate,
          transaction_type: 'receipt',
          direction: 'in',
          amount: paidAmountOriginal,
          currency_id: order.currency_id,
          exchange_rate: rate,
          counter_account_id: supplierAccounts.ACCOUNTS_RECEIVABLE,
          source_type: 'payment',
          source_id: supplierPaymentId,
          movement_stage: 'cleared',
          reference_number: order.order_number,
          journal_entry_id: supplierEntryId,
          status: 'posted',
          description: `دفعة واردة لأمر شراء ${order.order_number}`,
          created_by: userId,
          posted_by: userId,
        });
        await client.query(`UPDATE payments SET bank_transaction_id = $1 WHERE id = $2`, [
          bat.id,
          supplierPaymentId,
        ]);
      }

      if (salesInvoiceId) {
        await updateInvoicePaidAmount(client, { invoiceId: salesInvoiceId, paidAmountOriginal });
      }
    } finally {
      await setTenantContext(client, companyId, userId);
    }
  }

  return {
    type,
    paid_amount: paidAmountBase,
    paid_amount_original: paidAmountOriginal,
    paid_at: new Date().toISOString(),
    payment_id: paymentId,
  };
}

async function updateInvoicePaidAmount(client, { invoiceId, paidAmountOriginal }) {
  const lock = await client.query(`SELECT id, total FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
  if (!lock.rowCount) throw new ApiError(404, `Invoice ${invoiceId} not found`);

  const amountNum = round2(paidAmountOriginal);
  if (!Number.isFinite(amountNum) || amountNum <= 0) {
    throw new ApiError(500, `Invalid paidAmountOriginal: ${paidAmountOriginal}`);
  }

  await client.query(
    `UPDATE invoices SET
       paid_amount = LEAST(COALESCE(paid_amount, 0) + $1, total),
       status = CASE WHEN COALESCE(paid_amount, 0) + $1 >= total - 0.01 THEN 'paid' ELSE 'partial' END
     WHERE id = $2`,
    [amountNum, invoiceId]
  );
}

async function createCashPaymentJournal(client, {
  companyId,
  userId,
  entryDate,
  amount,
  partyAccountId,
  cashAccountId,
  cashLabel = 'صندوق/بنك',
  description,
  isOutgoing,
  sourceType,
  sourceId,
}) {
  const amountNum = round2(amount);
  if (!Number.isFinite(amountNum) || amountNum <= 0) throw new ApiError(500, `Invalid payment amount: ${amount}`);
  if (!partyAccountId) throw new ApiError(500, 'partyAccountId is required');
  if (!cashAccountId) throw new ApiError(500, 'cashAccountId is required');

  const lines = isOutgoing
    ? [
        { account_id: partyAccountId, debit: amountNum, credit: 0, description },
        { account_id: cashAccountId, debit: 0, credit: amountNum, description: cashLabel },
      ]
    : [
        { account_id: cashAccountId, debit: amountNum, credit: 0, description: cashLabel },
        { account_id: partyAccountId, debit: 0, credit: amountNum, description },
      ];

  assertBalanced(lines, `payment:${sourceType}:${sourceId}`);

  const entry = await JournalEntry.create(client, companyId, {
    entry_date: entryDate,
    description,
    source_type: sourceType,
    source_id: sourceId,
    created_by: userId,
    lines,
  });

  await JournalEntry.post(client, companyId, entry.id, userId);
  return entry.id;
}

module.exports = {
  validatePaymentType,
  computePaymentAmounts,
  handlePayment,
  createCashPaymentJournal,
  updateInvoicePaidAmount,
};