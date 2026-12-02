// services/salesQuotation/send.js
const ApiError = require('../../errors/ApiError');
const SalesQuotation = require('../../models/SalesQuotation');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * إرسال عرض السعر للعميل (draft/approved → sent)
 * ملاحظة: في حالة وجود مسار موافقات نشط، يجب أن يكون معتمداً أولاً
 */
async function send(companyId, userId, id) {
  return withTenantTx(companyId, userId, async (client) => {
    const sq = await SalesQuotation.lockById(companyId, id, client);
    if (!sq) throw new ApiError(404, 'عرض السعر غير موجود');
    if (!['draft', 'approved'].includes(sq.status)) {
      throw new ApiError(400, `لا يمكن إرسال عرض في حالة "${sq.status}"`);
    }

    // إذا كانت draft وهناك مسار موافقات نشط → يجب أن يكون معتمداً
    if (sq.status === 'draft') {
      const wf = await client.query(
        `SELECT 1 FROM approval_workflows
          WHERE company_id = $1 AND document_type = 'sales_quote' AND is_active = TRUE
          LIMIT 1`,
        [companyId]
      );
      if (wf.rowCount) {
        throw new ApiError(400, 'يجب اعتماد عرض السعر أولاً قبل إرساله للعميل');
      }
    }

    await SalesQuotation.setStatus(companyId, id, 'sent', {
      sent_at: new Date(),
    }, client);

    return SalesQuotation.findById(companyId, id, client);
  });
}

module.exports = send;