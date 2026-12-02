// services/salesQuotation/reject.js
const ApiError = require('../../errors/ApiError');
const SalesQuotation = require('../../models/SalesQuotation');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * رفض مباشر (المسار المفضّل هو approvalEngine.decide)
 */
async function reject(companyId, userId, id, reason) {
  return withTenantTx(companyId, userId, async (client) => {
    const sq = await SalesQuotation.lockById(companyId, id, client);
    if (!sq) throw new ApiError(404, 'عرض السعر غير موجود');
    if (!['pending_approval'].includes(sq.status)) {
      throw new ApiError(400, `لا يمكن رفض عرض في حالة "${sq.status}"`);
    }

    await SalesQuotation.setStatus(companyId, id, 'rejected', {
      rejected_reason: reason || null,
    }, client);

    return SalesQuotation.findById(companyId, id, client);
  });
}

module.exports = reject;