// services/approvals/approvalDelegationService.js
const ApiError = require('../../errors/ApiError');
const ApprovalDelegation = require('../../models/ApprovalDelegation');
const { VALID_DOCUMENT_TYPES } = require('../../models/ApprovalWorkflow');
const { withTenantTx } = require('../treasury/treasuryHelper');

const list = async (companyId, filters) => ApprovalDelegation.list(companyId, filters);

const create = async (companyId, userId, payload) => {
  return withTenantTx(companyId, userId, async (client) => {
    const delegatorId = payload.delegator_user_id || userId;
    const delegateId = payload.delegate_user_id;
    if (!delegateId) throw new ApiError(400, 'المفوض إليه مطلوب');
    if (delegatorId === delegateId) throw new ApiError(400, 'لا يمكن تفويض المستخدم لنفسه');

    if (payload.document_type !== undefined && payload.document_type !== null) {
      if (!VALID_DOCUMENT_TYPES.includes(payload.document_type)) {
        throw new ApiError(400, `نوع مستند غير صالح للتفويض: ${payload.document_type}`);
      }
    }

    const uniqueUserIds = [...new Set([delegatorId, delegateId])];
    const uChk = await client.query(
      `SELECT id FROM users WHERE company_id = $1 AND id = ANY($2::uuid[]) AND is_active = TRUE`,
      [companyId, uniqueUserIds]
    );
    if (uChk.rowCount < uniqueUserIds.length) {
      throw new ApiError(400, 'أحد المستخدمين غير موجود أو غير نشط في هذه الشركة');
    }

    return ApprovalDelegation.create(client, companyId, {
      ...payload,
      delegator_user_id: delegatorId,
      delegate_user_id: delegateId,
      created_by: userId,
    });
  });
};

const deactivate = async (companyId, userId, id, isOwner = false) => {
  return withTenantTx(companyId, userId, async (client) => {
    const r = await client.query(
      `SELECT * FROM approval_delegations WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!r.rowCount) throw new ApiError(404, 'التفويض غير موجود');
    if (r.rows[0].delegator_user_id !== userId && !isOwner) {
      throw new ApiError(403, 'لا تملك صلاحية إلغاء تفويض مستخدم آخر');
    }

    const upd = await client.query(
      `UPDATE approval_delegations
       SET is_active = FALSE
       WHERE id = $1 AND company_id = $2
       RETURNING *`,
      [id, companyId]
    );
    return upd.rows[0];
  });
};

module.exports = { list, create, deactivate };