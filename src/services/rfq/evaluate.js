// services/rfq/evaluate.js
const ApiError = require('../../errors/ApiError');
const Rfq = require('../../models/Rfq');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * تحديث حالة RFQ إلى evaluating (إن لم تكن كذلك)
 */
async function evaluate(companyId, userId, id) {
  return withTenantTx(companyId, userId, async (client) => {
    const rfq = await Rfq.lockById(companyId, id, client);
    if (!rfq) throw new ApiError(404, 'RFQ غير موجود');
    if (!['sent', 'evaluating'].includes(rfq.status)) {
      throw new ApiError(400, `لا يمكن الانتقال للتقييم من حالة "${rfq.status}"`);
    }
    const quotes = await client.query(
      `SELECT COUNT(*)::int AS c FROM rfq_quotes WHERE rfq_id = $1 AND company_id = $2`,
      [id, companyId]
    );
    if ((quotes.rows[0]?.c || 0) === 0) {
      throw new ApiError(400, 'لا يمكن التقييم قبل استلام عرض مورد واحد على الأقل');
    }
    if (rfq.status !== 'evaluating') {
      await Rfq.setStatus(companyId, id, 'evaluating', {}, client);
    }
    return Rfq.findById(companyId, id, client);
  });
}

module.exports = evaluate;