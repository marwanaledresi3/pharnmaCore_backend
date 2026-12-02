// services/rfq/send.js
const ApiError = require('../../errors/ApiError');
const Rfq = require('../../models/Rfq');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * إرسال RFQ (draft → sent)
 * - يتحقق من وجود بنود
 * - يحدّث الحالة إلى sent
 * - (اختياري) يمكن هنا إطلاق إشعارات للموردين
 */
async function send(companyId, userId, id) {
  return withTenantTx(companyId, userId, async (client) => {
    const rfq = await Rfq.lockById(companyId, id, client);
    if (!rfq) throw new ApiError(404, 'RFQ غير موجود');
    if (rfq.status !== 'draft') {
      throw new ApiError(400, `لا يمكن إرسال RFQ في حالة "${rfq.status}"`);
    }

    const items = await client.query(
      `SELECT COUNT(*)::int AS c FROM rfq_items WHERE rfq_id = $1 AND company_id = $2`,
      [id, companyId]
    );
    if ((items.rows[0]?.c || 0) === 0) {
      throw new ApiError(400, 'لا يمكن إرسال RFQ بدون بنود');
    }

    await Rfq.setStatus(companyId, id, 'sent', {}, client);
    return Rfq.findById(companyId, id, client);
  });
}

module.exports = send;