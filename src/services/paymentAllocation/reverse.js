// services/paymentAllocation/reverse.js
const ApiError = require('../../errors/ApiError');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * عكس توزيع معين وإرجاع المبالغ للسند والفاتورة
 * يستدعي دالة SQL: fn_reverse_payment_allocation
 *
 * params:
 *   allocationId: UUID
 *   reason?: string
 */
async function reverse(companyId, userId, allocationId, reason = null) {
  if (!allocationId) throw new ApiError(400, 'allocation_id مطلوب');

  return withTenantTx(companyId, userId, async (client) => {
    // قفل التوزيع والتحقق من الملكية
    const lock = await client.query(
      `SELECT pa.id, pa.status, pa.payment_id, pa.invoice_id, pa.allocated_amount
       FROM payment_allocations pa
       WHERE pa.id = $1 AND pa.company_id = $2
       FOR UPDATE`,
      [allocationId, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'التوزيع غير موجود');
    if (lock.rows[0].status !== 'active') {
      throw new ApiError(400, `لا يمكن عكس توزيع في حالة ${lock.rows[0].status}`);
    }

    const { payment_id, invoice_id } = lock.rows[0];

    // استدعاء دالة PostgreSQL (تُرجع void)
    await client.query(
      `SELECT public.fn_reverse_payment_allocation($1, $2, $3)`,
      [allocationId, userId, reason]
    );

    // إعادة الحالات المحدّثة
    const updatedPayment = await client.query(
      `SELECT id, amount, allocated_amount, status FROM payments WHERE id = $1`,
      [payment_id]
    );

    const updatedInvoice = await client.query(
      `SELECT id, invoice_number, total, paid_amount, status FROM invoices WHERE id = $1`,
      [invoice_id]
    );

    const updatedAlloc = await client.query(
      `SELECT id, status, reversed_by, reversed_at, reversal_reason
       FROM payment_allocations WHERE id = $1`,
      [allocationId]
    );

    return {
      allocation: updatedAlloc.rows[0],
      payment: updatedPayment.rows[0],
      invoice: updatedInvoice.rows[0],
    };
  });
}

module.exports = { reverse };
