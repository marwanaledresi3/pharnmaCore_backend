// services/salesQuotation/cancel.js
const ApiError = require('../../errors/ApiError');
const SalesQuotation = require('../../models/SalesQuotation');
const { withTenantTx } = require('../treasury/treasuryHelper');

async function cancel(companyId, userId, id) {
  return withTenantTx(companyId, userId, async (client) => {
    const cancelled = await SalesQuotation.cancelEditable(companyId, id, client);
    if (!cancelled) {
      throw new ApiError(400, 'لا يمكن إلغاء عرض السعر في حالته الحالية أو غير موجود');
    }
    return SalesQuotation.findById(companyId, id, client);
  });
}

module.exports = cancel;