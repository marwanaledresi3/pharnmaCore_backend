// services/paymentGroup/create.js
const ApiError = require('../../errors/ApiError');
const PaymentGroup = require('../../models/PaymentGroup');
const PaymentGroupLine = require('../../models/PaymentGroupLine');
const PaymentGroupTarget = require('../../models/PaymentGroupTarget');
const NumberingService = require('../numberingService');
const { withTenantTx } = require('../treasury/treasuryHelper');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * التحقق من أن الفاتورة تنتمي للشركة وأن نوعها متوافق مع direction
 */
async function validateInvoice(client, companyId, invoiceId, direction) {
  const r = await client.query(
    `SELECT id, invoice_type, customer_id, supplier_id, status, total, paid_amount
     FROM invoices
     WHERE id = $1 AND company_id = $2
       AND status IN ('unpaid', 'partial')
     FOR UPDATE`,
    [invoiceId, companyId]
  );
  if (!r.rowCount) {
    throw new ApiError(400, 'الفاتورة غير موجودة أو ليست في حالة قابلة للسداد');
  }
  const inv = r.rows[0];

  // التحقق من تطابق نوع الفاتورة مع direction
  if (direction === 'in' && !['sale', 'sales'].includes(inv.invoice_type)) {
    throw new ApiError(400, 'direction=in يتطلب فاتورة مبيعات');
  }
  if (direction === 'out' && !['purchase', 'purchases'].includes(inv.invoice_type)) {
    throw new ApiError(400, 'direction=out يتطلب فاتورة مشتريات');
  }
  return inv;
}

/**
 * التحقق من العميل/المورد
 */
async function validateParty(client, companyId, { party_type, customer_id, supplier_id }) {
  if (party_type === 'customer') {
    const r = await client.query(
      `SELECT id FROM customers WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [customer_id, companyId]
    );
    if (!r.rowCount) throw new ApiError(400, 'العميل غير موجود أو غير نشط');
  } else {
    const r = await client.query(
      `SELECT id FROM suppliers WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
      [supplier_id, companyId]
    );
    if (!r.rowCount) throw new ApiError(400, 'المورد غير موجود أو غير نشط');
  }
}

/**
 * التحقق من مصادر الدفع (cash_register / bank_account)
 */
async function validateSources(client, companyId, lines) {
  for (const [i, line] of lines.entries()) {
    if (line.cash_register_id) {
      const r = await client.query(
        `SELECT id, is_active FROM cash_registers WHERE id = $1 AND company_id = $2`,
        [line.cash_register_id, companyId]
      );
      if (!r.rowCount) throw new ApiError(400, `البند ${i + 1}: الصندوق غير موجود`);
      if (!r.rows[0].is_active) throw new ApiError(400, `البند ${i + 1}: الصندوق غير نشط`);
    }
    if (line.bank_account_id) {
      const r = await client.query(
        `SELECT id, is_active FROM bank_accounts WHERE id = $1 AND company_id = $2`,
        [line.bank_account_id, companyId]
      );
      if (!r.rowCount) throw new ApiError(400, `البند ${i + 1}: الحساب البنكي غير موجود`);
      if (!r.rows[0].is_active) throw new ApiError(400, `البند ${i + 1}: الحساب البنكي غير نشط`);
    }
    if (line.source_payment_id) {
      const r = await client.query(
        `SELECT id, status, amount, allocated_amount
         FROM payments WHERE id = $1 AND company_id = $2
           AND status = 'confirmed'
         FOR UPDATE`,
        [line.source_payment_id, companyId]
      );
      if (!r.rowCount) {
        throw new ApiError(400, `البند ${i + 1}: السند المصدر غير موجود أو غير مؤكد`);
      }
      const src = r.rows[0];
      const unallocated = round2(src.amount - src.allocated_amount);
      if (unallocated < round2(line.amount) - 0.01) {
        throw new ApiError(
          400,
          `البند ${i + 1}: الرصيد غير الموزع في السند المصدر (${unallocated}) أقل من المبلغ المطلوب (${line.amount})`
        );
      }
    }
  }
}

/**
 * إنشاء مجموعة دفع مختلط (Draft)
 *
 * payload:
 *   direction: 'in' | 'out'
 *   party_type: 'customer' | 'supplier'
 *   customer_id? / supplier_id?
 *   currency_id
 *   exchange_rate?
 *   lines: [{ method, amount, cash_register_id?, bank_account_id?, ... }]
 *   targets?: [{ invoice_id, allocated_amount }]  (اختياري — أو invoice_id واحد في الهيدر)
 *   invoice_id? (اختصار لفاتورة واحدة)
 *   notes?
 *   idempotency_key?
 *   group_date?
 */
async function create(companyId, userId, payload) {
  // تحقق أساسي
  if (!payload.direction) throw new ApiError(400, 'direction مطلوب');
  if (!payload.party_type) throw new ApiError(400, 'party_type مطلوب');
  if (!payload.currency_id) throw new ApiError(400, 'currency_id مطلوب');
  if (!Array.isArray(payload.lines) || payload.lines.length === 0) {
    throw new ApiError(400, 'lines مطلوب (بند واحد على الأقل)');
  }

  // تحقق party
  await validateParty(null, companyId, payload);

  // حساب الإجمالي من البنود
  const totalAmount = round2(
    payload.lines.reduce((sum, l) => sum + Number(l.amount || 0), 0)
  );
  if (totalAmount <= 0) {
    throw new ApiError(400, 'مجموع البنود يجب أن يكون > 0');
  }

  return withTenantTx(companyId, userId, async (client) => {
    // التحقق من الفواتير المستهدفة
    const targets = payload.targets || [];
    if (payload.invoice_id && targets.length === 0) {
      targets.push({ invoice_id: payload.invoice_id, allocated_amount: totalAmount });
    }

    for (const t of targets) {
      await validateInvoice(client, companyId, t.invoice_id, payload.direction);
    }

    // مجموع الأهداف يجب ألا يتجاوز الإجمالي
    const targetsSum = round2(
      targets.reduce((s, t) => s + Number(t.allocated_amount || 0), 0)
    );
    if (targetsSum > totalAmount + 0.01) {
      throw new ApiError(
        400,
        `مجموع توزيع الفواتير (${targetsSum}) يتجاوز إجمالي الدفع (${totalAmount})`
      );
    }

    // التحقق من مصادر الدفع
    await validateSources(client, companyId, payload.lines);

    // توليد رقم المجموعة
    const groupNumber = await NumberingService.next(client, companyId, 'payment_group', {
      prefix: 'SPG-',
      pad: 5,
    });

    // إنشاء الهيدر
    const group = await PaymentGroup.createHeader(client, companyId, {
      group_number: groupNumber,
      group_date: payload.group_date || new Date().toISOString().slice(0, 10),
      direction: payload.direction,
      party_type: payload.party_type,
      customer_id: payload.customer_id,
      supplier_id: payload.supplier_id,
      currency_id: payload.currency_id,
      exchange_rate: payload.exchange_rate || 1,
      total_amount: totalAmount,
      invoice_id: payload.invoice_id || null,
      notes: payload.notes,
      idempotency_key: payload.idempotency_key,
      created_by: userId,
    });

    // إنشاء البنود
    const lines = await PaymentGroupLine.bulkCreate(client, companyId, group.id, payload.lines);

    // إنشاء الأهداف
    const createdTargets = await PaymentGroupTarget.bulkCreate(client, companyId, group.id, targets);

    return {
      ...group,
      lines,
      targets: createdTargets,
    };
  });
}

module.exports = { create };
