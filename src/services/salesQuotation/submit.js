// services/salesQuotation/submit.js
const ApiError = require('../../errors/ApiError');
const SalesQuotation = require('../../models/SalesQuotation');
const approvalEngine = require('../approvals/approvalEngineService');
const { withTenantTx } = require('../treasury/treasuryHelper');

async function submit(companyId, userId, id) {
  const outcome = await withTenantTx(companyId, userId, async (client) => {
    const sq = await SalesQuotation.lockById(companyId, id, client);
    if (!sq) throw new ApiError(404, 'عرض السعر غير موجود');
    if (!['draft', 'returned_for_edit'].includes(sq.status)) {
      throw new ApiError(400, `لا يمكن إرسال عرض السعر في حالة "${sq.status}"`);
    }

    const items = await client.query(
      `SELECT COUNT(*)::int AS c FROM sales_quotation_items
        WHERE quotation_id = $1 AND company_id = $2`,
      [id, companyId]
    );
    if ((items.rows[0]?.c || 0) === 0) {
      throw new ApiError(400, 'لا يمكن إرسال عرض سعر بدون بنود');
    }

    const approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'sales_quote',
        entity_table: 'sales_quotations',
        entity_id: sq.id,
        document_number: sq.quotation_number,
        title: `عرض سعر رقم ${sq.quotation_number}`,
        amount: Number(sq.total || 0),
        currency_id: sq.currency_id,
        branch_id: sq.branch_id,
        discount_rate: sq.discount_rate != null ? Number(sq.discount_rate) : null,
      },
      client
    );

    if (approvalOutcome.auto_approved) {
      await SalesQuotation.setStatus(companyId, id, 'approved', {
        approval_request_id: approvalOutcome.request?.id || null,
      }, client);
    } else if (approvalOutcome.required) {
      await SalesQuotation.setStatus(companyId, id, 'pending_approval', {
        approval_request_id: approvalOutcome.request?.id || null,
      }, client);
    }

    const full = await SalesQuotation.findById(companyId, id, client);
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