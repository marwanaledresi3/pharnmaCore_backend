// services/purchaseRequest/submit.js
const ApiError = require('../../errors/ApiError');
const PurchaseRequest = require('../../models/PurchaseRequest');
const approvalEngine = require('../approvals/approvalEngineService');
const { withTenantTx } = require('../treasury/treasuryHelper');

async function submit(companyId, userId, id) {
  const outcome = await withTenantTx(companyId, userId, async (client) => {
    const pr = await PurchaseRequest.lockById(companyId, id, client);
    if (!pr) throw new ApiError(404, 'طلب الشراء غير موجود');
    if (!['draft', 'returned_for_edit'].includes(pr.status)) {
      throw new ApiError(400, `لا يمكن إرسال طلب الشراء في حالة "${pr.status}"`);
    }

    const items = await client.query(
      `SELECT COUNT(*)::int AS c FROM purchase_request_items
        WHERE purchase_request_id = $1 AND company_id = $2`,
      [id, companyId]
    );
    if ((items.rows[0]?.c || 0) === 0) {
      throw new ApiError(400, 'لا يمكن إرسال طلب شراء بدون بنود');
    }

    const approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'purchase_request',
        entity_table: 'purchase_requests',
        entity_id: pr.id,
        document_number: pr.request_number,
        title: `طلب شراء رقم ${pr.request_number}`,
        amount: Number(pr.estimated_total || 0),
        currency_id: pr.currency_id,
        branch_id: pr.branch_id,
        department_id: pr.department_id,
      },
      client
    );

    if (approvalOutcome.auto_approved) {
      await PurchaseRequest.setStatus(companyId, id, 'approved', {
        approved_by: userId,
        approved_at: new Date(),
        approval_request_id: approvalOutcome.request?.id || null,
      }, client);
    } else if (approvalOutcome.required) {
      await PurchaseRequest.setStatus(companyId, id, 'pending_approval', {
        approval_request_id: approvalOutcome.request?.id || null,
      }, client);
    }

    const full = await PurchaseRequest.findById(companyId, id, client);
    return { full, approvalOutcome };
  });

  await approvalEngine.dispatchPendingNotifications(companyId, outcome.approvalOutcome);

  return {
    ...outcome.full,
    auto_approved: outcome.approvalOutcome.auto_approved,
    approval_request: outcome.approvalOutcome.request,
  };
}

module.exports = submit;