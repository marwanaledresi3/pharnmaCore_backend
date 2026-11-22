// models/ApprovalDelegation.js
const { withTenantRead, paginate } = require('../services/treasury/treasuryHelper');

class ApprovalDelegation {
  static async list(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const { delegator_user_id, delegate_user_id, is_active, active_now, page = 1, limit = 20 } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit);

      const params = [companyId];
      const conds = ['d.company_id = $1'];

      if (delegator_user_id) {
        params.push(delegator_user_id);
        conds.push(`d.delegator_user_id = $${params.length}`);
      }
      if (delegate_user_id) {
        params.push(delegate_user_id);
        conds.push(`d.delegate_user_id = $${params.length}`);
      }
      if (is_active !== undefined) {
        params.push(is_active === true || is_active === 'true');
        conds.push(`d.is_active = $${params.length}`);
      }
      if (active_now === true || active_now === 'true') {
        conds.push(`d.is_active = TRUE AND d.valid_from <= NOW() AND d.valid_to >= NOW()`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT
           d.*,
           u1.name AS delegator_name,
           u2.name AS delegate_name,
           uc.name AS created_by_name
         FROM approval_delegations d
         JOIN users u1 ON u1.id = d.delegator_user_id
         JOIN users u2 ON u2.id = d.delegate_user_id
         LEFT JOIN users uc ON uc.id = d.created_by
         WHERE ${where}
         ORDER BY d.valid_from DESC, d.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM approval_delegations d WHERE ${where}`,
        params.slice(0, -2)
      );

      const total = countRes.rows[0].total;
      return {
        items: rows.rows,
        pagination: { page: pg, limit: lm, total, pages: Math.ceil(total / lm) },
      };
    });
  }

  static async findActiveDelegate(client, companyId, delegatorUserId, documentType = null) {
    const r = await client.query(
      `SELECT *
       FROM approval_delegations
       WHERE company_id = $1
         AND delegator_user_id = $2
         AND is_active = TRUE
         AND valid_from <= NOW()
         AND valid_to >= NOW()
         AND (document_type IS NULL OR document_type = $3)
       ORDER BY (document_type IS NOT NULL) DESC, created_at DESC
       LIMIT 1`,
      [companyId, delegatorUserId, documentType]
    );
    return r.rows[0] || null;
  }

  static async create(client, companyId, data) {
    const r = await client.query(
      `INSERT INTO approval_delegations (
         company_id, delegator_user_id, delegate_user_id,
         document_type, valid_from, valid_to, reason, is_active, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        companyId,
        data.delegator_user_id,
        data.delegate_user_id,
        data.document_type || null,
        data.valid_from,
        data.valid_to,
        data.reason || null,
        data.is_active ?? true,
        data.created_by || null,
      ]
    );
    return r.rows[0];
  }
}

module.exports = ApprovalDelegation;