// services/paymentGroup/confirm.js
const ApiError = require('../../errors/ApiError');
const PaymentGroup = require('../../models/PaymentGroup');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * اعتماد مجموعة الدفع المختلط
 * يستدعي دالة SQL: fn_confirm_payment_group
 *
 * تقوم الدالة بـ:
 *  - التحقق من تطابق مجموع البنود مع الإجمالي
 *  - إنشاء قيد محاسبي موحد لكل البنود (بما فيها credit_balance)
 *  - إنشاء سجلات payments فرعية لكل بند (عدا credit_balance)
 *  - إنشاء سجلات cheques عند method='cheque'
 *  - إنشاء حركات بنكية عند bank/card/wallet
 *  - تحديث ورديات الصناديق
 *  - توزيع المبالغ على الفواتير المستهدفة عبر fn_allocate_payment
 *  - ترحيل القيد إلى posted
 */
async function confirm(companyId, userId, groupId) {
  return withTenantTx(companyId, userId, async (client) => {
    // قفل المجموعة
    const lock = await client.query(
      `SELECT id, status, group_number FROM payment_groups
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [groupId, companyId]
    );
    if (!lock.rowCount) {
      throw new ApiError(404, 'مجموعة الدفع غير موجودة');
    }
    if (lock.rows[0].status !== 'draft') {
      throw new ApiError(
        400,
        `لا يمكن اعتماد مجموعة في حالة "${lock.rows[0].status}" — يجب أن تكون draft`
      );
    }

    // استدعاء دالة PostgreSQL
    const r = await client.query(
      `SELECT public.fn_confirm_payment_group($1, $2) AS je_id`,
      [groupId, userId]
    );

    const jeId = r.rows[0]?.je_id;

    // إعادة السجل الكامل بعد الاعتماد
    const group = await PaymentGroup.findById(client, companyId, groupId);
    const lines = await PaymentGroup.getLines(client, companyId, groupId);
    const targets = await PaymentGroup.getTargets(client, companyId, groupId);

    return {
      ...group,
      journal_entry_id: jeId,
      lines,
      targets,
    };
  });
}

module.exports = { confirm };
