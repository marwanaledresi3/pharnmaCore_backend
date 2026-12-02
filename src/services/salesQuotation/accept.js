// services/salesQuotation/accept.js
const ApiError = require('../../errors/ApiError');
const SalesQuotation = require('../../models/SalesQuotation');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * تسجيل قبول العميل لعرض السعر (sent → accepted)
 */
async function accept(companyId, userId, id) {
  return withTenantTx(companyId, userId, async (client) => {
    const sq = await SalesQuotation.lockById(companyId, id, client);
    if (!sq) throw new ApiError(404, 'عرض السعر غير موجود');
    if (sq.status !== 'sent') {
      throw new ApiError(400, `لا يمكن قبول عرض في حالة "${sq.status}" (يجب أن يكون sent)`);
    }
    if (sq.valid_until < new Date().toISOString().slice(0, 10)) {
      throw new ApiError(400, `عرض السعر منتهي الصلاحية (valid_until=${sq.valid_until})`);
    }

    await SalesQuotation.setStatus(companyId, id, 'accepted', {
      accepted_at: new Date(),
    }, client);

    return SalesQuotation.findById(companyId, id, client);
  });
}

module.exports = accept;