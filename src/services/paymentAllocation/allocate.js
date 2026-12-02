// services/paymentAllocation/allocate.js
const ApiError = require('../../errors/ApiError');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * توزيع مبلغ من سند مؤكد على فاتورة محددة
 * يستدعي دالة SQL: fn_allocate_payment
 *
 * params:
 *   paymentId: UUID
 *   invoiceId: UUID
 *   amount: number > 0
 *   notes?: string
 */
async function allocate(companyId, userId, { payment_id, invoice_id, amount, notes = null }) {
  if (!payment_id) throw new ApiError(400, 'payment_id مطلوب');
  if (!invoice_id) throw new ApiError(400, 'invoice_id مطلوب');
  const amt = Number(amount);
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new ApiError(400, 'amount يجب أن يكون > 0');
  }

  return withTenantTx(companyId, userId, async (client) => {
    // قفل السند والتحقق
    const payLock = await client.query(
      `SELECT id, status, amount, allocated_amount, company_id
       FROM payments WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [payment_id, companyId]
    );
    if (!payLock.rowCount) throw new ApiError(404, 'السند غير موجود');
    if (payLock.rows[0].status !== 'confirmed') {
      throw new ApiError(400, `لا يمكن توزيع سند في حالة ${payLock.rows[0].status}`);
    }

    // قفل الفاتورة
    const invLock = await client.query(
      `SELECT id, status, company_id FROM invoices WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [invoice_id, companyId]
    );
    if (!invLock.rowCount) throw new ApiError(404, 'الفاتورة غير موجودة');

    // استدعاء دالة PostgreSQL
    const r = await client.query(
      `SELECT public.fn_allocate_payment($1, $2, $3, $4, $5) AS allocation_id`,
      [payment_id, invoice_id, amt, userId, notes]
    );

    const allocationId = r.rows[0]?.allocation_id;
    if (!allocationId) {
      throw new ApiError(500, 'فشل التوزيع — لم يُرجع معرف التوزيع');
    }

    // إعادة التوزيع المنشأ + السند + الفاتورة بعد التحديث
    const alloc = await client.query(
      `SELECT pa.*, i.invoice_number, p.voucher_number AS payment_voucher
       FROM payment_allocations pa
       JOIN invoices i ON i.id = pa.invoice_id
       JOIN payments p ON p.id = pa.payment_id
       WHERE pa.id = $1`,
      [allocationId]
    );

    const updatedPayment = await client.query(
      `SELECT id, amount, allocated_amount, status FROM payments WHERE id = $1`,
      [payment_id]
    );

    const updatedInvoice = await client.query(
      `SELECT id, invoice_number, total, paid_amount, status FROM invoices WHERE id = $1`,
      [invoice_id]
    );

    return {
      allocation: alloc.rows[0],
      payment: updatedPayment.rows[0],
      invoice: updatedInvoice.rows[0],
    };
  });
}

module.exports = { allocate };
