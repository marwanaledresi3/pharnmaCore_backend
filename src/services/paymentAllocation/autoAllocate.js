// services/paymentAllocation/autoAllocate.js
const ApiError = require('../../errors/ApiError');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * توزيع تلقائي FIFO للمبلغ غير الموزع من سند على أقدم الفواتير المفتوحة
 * يستدعي دالة SQL: fn_auto_allocate_payment_fifo
 *
 * params:
 *   paymentId: UUID
 *
 * returns: عدد الفواتير التي تم التوزيع عليها
 */
async function autoAllocate(companyId, userId, paymentId) {
  if (!paymentId) throw new ApiError(400, 'payment_id مطلوب');

  return withTenantTx(companyId, userId, async (client) => {
    // قفل السند
    const lock = await client.query(
      `SELECT id, status, amount, allocated_amount
       FROM payments WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [paymentId, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'السند غير موجود');
    if (lock.rows[0].status !== 'confirmed') {
      throw new ApiError(400, `لا يمكن توزيع سند في حالة ${lock.rows[0].status}`);
    }

    const unallocated = Number(lock.rows[0].amount) - Number(lock.rows[0].allocated_amount || 0);
    if (unallocated <= 0.005) {
      return { count: 0, message: 'السند موزّع بالكامل — لا يوجد رصيد للتوزيع' };
    }

    // استدعاء دالة PostgreSQL
    const r = await client.query(
      `SELECT public.fn_auto_allocate_payment_fifo($1, $2) AS allocated_count`,
      [paymentId, userId]
    );

    const count = Number(r.rows[0]?.allocated_count || 0);

    // إعادة الحالة النهائية للسند + التوزيعات الجديدة
    const updatedPayment = await client.query(
      `SELECT id, amount, allocated_amount, status FROM payments WHERE id = $1`,
      [paymentId]
    );

    const allocations = await client.query(
      `SELECT
         pa.id, pa.allocation_date, pa.allocated_amount, pa.invoice_amount,
         pa.status, pa.notes,
         i.invoice_number, i.invoice_type,
         i.total AS invoice_total, i.paid_amount, i.status AS invoice_status
       FROM payment_allocations pa
       JOIN invoices i ON i.id = pa.invoice_id
       WHERE pa.payment_id = $1 AND pa.status = 'active'
       ORDER BY pa.allocation_date DESC, pa.created_at DESC`,
      [paymentId]
    );

    return {
      count,
      payment: updatedPayment.rows[0],
      allocations: allocations.rows,
    };
  });
}

module.exports = { autoAllocate };
