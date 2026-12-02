// services/purchaseRequest/cancel.js
const ApiError = require('../../errors/ApiError');
const PurchaseRequest = require('../../models/PurchaseRequest');
const { withTenantTx } = require('../treasury/treasuryHelper');

async function cancel(companyId, userId, id) {
  return withTenantTx(companyId, userId, async (client) => {
    const cancelled = await PurchaseRequest.cancelEditable(companyId, id, client);
    if (!cancelled) {
      throw new ApiError(400, 'لا يمكن إلغاء طلب الشراء في حالته الحالية أو غير موجود');
    }
    return PurchaseRequest.findById(companyId, id, client);
  });
}

module.exports = cancel;