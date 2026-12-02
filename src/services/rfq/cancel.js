// services/rfq/cancel.js
const ApiError = require('../../errors/ApiError');
const Rfq = require('../../models/Rfq');
const { withTenantTx } = require('../treasury/treasuryHelper');

async function cancel(companyId, userId, id) {
  return withTenantTx(companyId, userId, async (client) => {
    const cancelled = await Rfq.cancelEditable(companyId, id, client);
    if (!cancelled) {
      throw new ApiError(400, 'لا يمكن إلغاء RFQ في حالته الحالية أو غير موجود');
    }
    return Rfq.findById(companyId, id, client);
  });
}

module.exports = cancel;