// services/paymentGroup/get.js
const ApiError = require('../../errors/ApiError');
const PaymentGroup = require('../../models/PaymentGroup');
const { withTenantRead } = require('../treasury/treasuryHelper');

/**
 * جلب مجموعة دفع واحدة مع كل التفاصيل (بنود + أهداف + توزيعات)
 */
async function getById(companyId, groupId) {
  return withTenantRead(companyId, async (client) => {
    const group = await PaymentGroup.findById(client, companyId, groupId);
    if (!group) {
      throw new ApiError(404, 'مجموعة الدفع غير موجودة');
    }
    const lines = await PaymentGroup.getLines(client, companyId, groupId);
    const targets = await PaymentGroup.getTargets(client, companyId, groupId);

    // جلب التوزيعات المرتبطة بمجموعة الدفع (عبر السندات الفرعية)
    const allocs = await client.query(
      `SELECT
         pa.id, pa.allocation_date, pa.allocated_amount, pa.invoice_amount,
         pa.allocation_exchange_rate, pa.status, pa.notes,
         pa.reversed_at, pa.reversal_reason,
         i.invoice_number, i.invoice_type,
         p.voucher_number AS payment_voucher,
         p.method AS payment_method
       FROM payment_allocations pa
       JOIN payments p ON p.id = pa.payment_id
       JOIN invoices i ON i.id = pa.invoice_id
       WHERE p.payment_group_id = $1
         AND pa.company_id = $2
       ORDER BY pa.allocation_date DESC, pa.created_at DESC`,
      [groupId, companyId]
    );

    return {
      ...group,
      lines,
      targets,
      allocations: allocs.rows,
    };
  });
}

module.exports = { getById };
