// services/paymentGroup/cancel.js
const ApiError = require('../../errors/ApiError');
const PaymentGroup = require('../../models/PaymentGroup');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * إلغاء مجموعة دفع مختلط مؤكدة
 * يستدعي دالة SQL: fn_cancel_payment_group
 *
 * تقوم الدالة بـ:
 *  - إنشاء قيد عكس للقيد الأصلي
 *  - عكس جميع التوزيعات على الفواتير (fn_reverse_payment_allocation)
 *  - إلغاء حركات البنك المرتبطة
 *  - عكس تحديثات ورديات الصناديق
 *  - إلغاء الشيكات المرتبطة
 *  - إلغاء السندات الفرعية المنشأة
 */
async function cancel(companyId, userId, groupId, reason = null) {
  return withTenantTx(companyId, userId, async (client) => {
    const lock = await client.query(
      `SELECT id, status, group_number FROM payment_groups
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [groupId, companyId]
    );
    if (!lock.rowCount) {
      throw new ApiError(404, 'مجموعة الدفع غير موجودة');
    }
    if (lock.rows[0].status !== 'confirmed') {
      throw new ApiError(
        400,
        `لا يمكن إلغاء مجموعة في حالة "${lock.rows[0].status}" — يجب أن تكون confirmed`
      );
    }

    // استدعاء دالة PostgreSQL
    const r = await client.query(
      `SELECT public.fn_cancel_payment_group($1, $2, $3) AS rev_je_id`,
      [groupId, userId, reason]
    );

    const revJeId = r.rows[0]?.rev_je_id;

    const group = await PaymentGroup.findById(client, companyId, groupId);
    const lines = await PaymentGroup.getLines(client, companyId, groupId);
    const targets = await PaymentGroup.getTargets(client, companyId, groupId);

    return {
      ...group,
      reversal_journal_entry_id: revJeId,
      lines,
      targets,
    };
  });
}

module.exports = { cancel };
