// services/purchaseRequest/reject.js
const ApiError = require('../../errors/ApiError');
const PurchaseRequest = require('../../models/PurchaseRequest');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * رفض مباشر (بدون محرك الموافقات)
 * ملاحظة: في الحالة الطبيعية، الرفض يتم عبر approvalEngine.decide
 */
async function reject(companyId, userId, id, reason) {
  return withTenantTx(companyId, userId, async (client) => {
    const pr = await PurchaseRequest.lockById(companyId, id, client);
    if (!pr) throw new ApiError(404, 'طلب الشراء غير موجود');
    if (!['pending_approval'].includes(pr.status)) {
      throw new ApiError(400, `لا يمكن رفض طلب في حالة "${pr.status}"`);
    }

    const updated = await PurchaseRequest.setStatus(companyId, id, 'rejected', {
      rejected_reason: reason || null,
    }, client);

    return PurchaseRequest.findById(companyId, id, client);
  });
}

module.exports = reject;