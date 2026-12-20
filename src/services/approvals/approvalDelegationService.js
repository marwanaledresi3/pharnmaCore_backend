// services/approvals/approvalDelegationService.js
const ApiError = require('../../errors/ApiError');
const ApprovalDelegation = require('../../models/ApprovalDelegation');
const { VALID_DOCUMENT_TYPES } = require('../../models/ApprovalWorkflow');
const { withTenantTx, withTenantRead } = require('../treasury/treasuryHelper');

const list = async (companyId, filters) =>
  withTenantRead(companyId, (client) => ApprovalDelegation.list(companyId, filters, client));

const create = async (companyId, userId, payload = {}, isOwner = false) => {
  return withTenantTx(companyId, userId, async (client) => {
    const delegatorId = payload.delegator_user_id || userId;
    const delegateId = payload.delegate_user_id;

    if (!delegateId) throw new ApiError(400, 'المفوض إليه مطلوب');
    if (delegatorId === delegateId) throw new ApiError(400, 'لا يمكن تفويض المستخدم لنفسه');

    if (delegatorId !== userId && !isOwner) {
      throw new ApiError(403, 'لا تملك صلاحية إنشاء تفويض نيابةً عن مستخدم آخر');
    }

    if (payload.document_type !== undefined && payload.document_type !== null) {
      if (!VALID_DOCUMENT_TYPES.includes(payload.document_type)) {
        throw new ApiError(400, `نوع مستند غير صالح للتفويض: ${payload.document_type}`);
      }
    }

    if (payload.valid_from && payload.valid_to) {
      const fromTs = new Date(payload.valid_from).getTime();
      const toTs = new Date(payload.valid_to).getTime();
      if (!Number.isFinite(fromTs) || !Number.isFinite(toTs) || toTs < fromTs) {
        throw new ApiError(400, 'فترة التفويض غير صالحة: يجب أن يكون تاريخ النهاية >= تاريخ البداية');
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

    const dupChk = await client.query(
      `SELECT id
       FROM approval_delegations
       WHERE company_id = $1
         AND delegator_user_id = $2
         AND delegate_user_id = $3
         AND is_active = TRUE
         AND (
           ($4::text IS NULL AND document_type IS NULL)
           OR document_type = $4
         )
       LIMIT 1`,
      [companyId, delegatorId, delegateId, payload.document_type ?? null]
    );
    if (dupChk.rowCount) {
      throw new ApiError(409, 'يوجد تفويض نشط مطابق بالفعل لهذا المستخدم');
    }

    return ApprovalDelegation.create(client, companyId, {
      delegator_user_id: delegatorId,
      delegate_user_id: delegateId,
      document_type: payload.document_type ?? null,
      valid_from: payload.valid_from ?? null,
      valid_to: payload.valid_to ?? null,
      reason: payload.reason ?? null,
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
       SET is_active = FALSE,
           updated_at = NOW()
       WHERE id = $1 AND company_id = $2
       RETURNING *`,
      [id, companyId]
    );
    return upd.rows[0];
  });
};

module.exports = { list, create, deactivate };