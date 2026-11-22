// models/ApprovalRequest.js
const { withTenantRead, paginate } = require('../services/treasury/treasuryHelper');

class ApprovalRequest {
  static async list(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const {
        document_type,
        status,
        requested_by,
        entity_table,
        entity_id,
        search,
        page = 1,
        limit = 20,
      } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit);

      const params = [companyId];
      const conds = ['ar.company_id = $1'];

      if (document_type) {
        params.push(document_type);
        conds.push(`ar.document_type = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conds.push(`ar.status = $${params.length}`);
      }
      if (requested_by) {
        params.push(requested_by);
        conds.push(`ar.requested_by = $${params.length}`);
      }
      if (entity_table && entity_id) {
        params.push(entity_table, entity_id);
        conds.push(`ar.entity_table = $${params.length - 1} AND ar.entity_id = $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const p = params.length;
        conds.push(`(
          ar.request_number ILIKE $${p}
          OR ar.document_number ILIKE $${p}
          OR ar.title ILIKE $${p}
        )`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT
           ar.*,
           aw.name AS workflow_name,
           cu.code AS currency_code,
           cu.symbol AS currency_symbol,
           b.name AS branch_name,
           d.name AS department_name,
           req_u.name AS requested_by_name,
           fin_u.name AS final_decision_by_name
         FROM approval_requests ar
         LEFT JOIN approval_workflows aw ON aw.id = ar.workflow_id
         LEFT JOIN currencies cu ON cu.id = ar.currency_id
         LEFT JOIN branches b ON b.id = ar.branch_id
         LEFT JOIN departments d ON d.id = ar.department_id
         JOIN users req_u ON req_u.id = ar.requested_by
         LEFT JOIN users fin_u ON fin_u.id = ar.final_decision_by
         WHERE ${where}
         ORDER BY ar.submitted_at DESC, ar.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM approval_requests ar WHERE ${where}`,
        params.slice(0, -2)
      );

      const total = countRes.rows[0].total;
      return {
        items: rows.rows,
        pagination: { page: pg, limit: lm, total, pages: Math.ceil(total / lm) },
      };
    });
  }

  /**
   * صندوق الوارد للموافقات (الطلبات المعلقة الموجهة للمستخدم الحالي مباشرة أو عبر أدواره أو عبر التفويض)
   */
  static async listInboxForUser(companyId, userId, { document_type, only_overdue, page = 1, limit = 20 } = {}) {
    return withTenantRead(companyId, async (client) => {
      const { page: pg, limit: lm, offset } = paginate(page, limit);

      const params = [companyId, userId];
      const conds = [
        'v.company_id = $1',
        `(
          v.assigned_user_id = $2
          OR EXISTS (
            SELECT 1 FROM user_roles ur
            WHERE ur.user_id = $2 AND ur.role_id = v.assigned_role_id
          )
          OR EXISTS (
            SELECT 1 FROM approval_delegations ad
            WHERE ad.company_id = $1
              AND ad.delegator_user_id = v.assigned_user_id
              AND ad.delegate_user_id = $2
              AND ad.is_active = TRUE
              AND ad.valid_from <= NOW()
              AND ad.valid_to >= NOW()
              AND (ad.document_type IS NULL OR ad.document_type = v.document_type)
          )
        )`,
      ];

      if (document_type) {
        params.push(document_type);
        conds.push(`v.document_type = $${params.length}`);
      }
      if (only_overdue === true || only_overdue === 'true') {
        conds.push(`v.is_overdue = TRUE`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT v.*
         FROM v_pending_approval_tasks v
         WHERE ${where}
         ORDER BY v.is_overdue DESC, v.submitted_at ASC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM v_pending_approval_tasks v WHERE ${where}`,
        params.slice(0, -2)
      );

      const total = countRes.rows[0].total;
      return {
        items: rows.rows,
        pagination: { page: pg, limit: lm, total, pages: Math.ceil(total / lm) },
      };
    });
  }

  static async findById(client, companyId, id) {
    const exec = async (db) => {
      const head = await db.query(
        `SELECT
           ar.*,
           aw.name AS workflow_name,
           aw.allow_self_approval,
           aw.on_resubmit_mode,
           cu.code AS currency_code,
           cu.symbol AS currency_symbol,
           b.name AS branch_name,
           d.name AS department_name,
           req_u.name AS requested_by_name,
           fin_u.name AS final_decision_by_name
         FROM approval_requests ar
         LEFT JOIN approval_workflows aw ON aw.id = ar.workflow_id
         LEFT JOIN currencies cu ON cu.id = ar.currency_id
         LEFT JOIN branches b ON b.id = ar.branch_id
         LEFT JOIN departments d ON d.id = ar.department_id
         JOIN users req_u ON req_u.id = ar.requested_by
         LEFT JOIN users fin_u ON fin_u.id = ar.final_decision_by
         WHERE ar.id = $1 AND ar.company_id = $2`,
        [id, companyId]
      );
      if (!head.rowCount) return null;

      const [stepsRes, decRes] = await Promise.all([
        db.query(
          `SELECT ars.*,
                  au.name AS assigned_user_name,
                  ro.name AS assigned_role_name,
                  du.name AS delegated_from_name,
                  act.name AS acted_by_name
           FROM approval_request_steps ars
           LEFT JOIN users au ON au.id = ars.assigned_user_id
           LEFT JOIN roles ro ON ro.id = ars.assigned_role_id
           LEFT JOIN users du ON du.id = ars.delegated_from_user_id
           LEFT JOIN users act ON act.id = ars.acted_by
           WHERE ars.request_id = $1 AND ars.company_id = $2
           ORDER BY ars.revision_no DESC, ars.step_order ASC, ars.created_at ASC`,
          [id, companyId]
        ),
        db.query(
          `SELECT ad.*,
                  act.name AS actor_name,
                  beh.name AS on_behalf_of_name
           FROM approval_decisions ad
           JOIN users act ON act.id = ad.actor_user_id
           LEFT JOIN users beh ON beh.id = ad.on_behalf_of_user_id
           WHERE ad.request_id = $1 AND ad.company_id = $2
           ORDER BY ad.decided_at ASC`,
          [id, companyId]
        ),
      ]);

      return {
        ...head.rows[0],
        steps: stepsRes.rows,
        decisions: decRes.rows,
      };
    };
    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  static async getDashboardStats(companyId, userId) {
    return withTenantRead(companyId, async (client) => {
      const countsRes = await client.query(
        `SELECT
           COUNT(*) FILTER (WHERE status = 'pending')::int AS pending_total,
           COUNT(*) FILTER (WHERE status = 'returned_for_edit')::int AS returned_total,
           COUNT(*) FILTER (WHERE status = 'approved')::int AS approved_total,
           COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected_total,
           COUNT(*) FILTER (WHERE status = 'pending' AND requested_by = $2)::int AS my_pending_requests,
           COUNT(*) FILTER (WHERE status = 'returned_for_edit' AND requested_by = $2)::int AS my_returned_requests
         FROM approval_requests
         WHERE company_id = $1`,
        [companyId, userId]
      );

      const overdueRes = await client.query(
        `SELECT
           COUNT(*)::int AS my_inbox_count,
           COUNT(*) FILTER (WHERE v.is_overdue = TRUE)::int AS my_overdue_count
         FROM v_pending_approval_tasks v
         WHERE v.company_id = $1
           AND (
             v.assigned_user_id = $2
             OR EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = $2 AND ur.role_id = v.assigned_role_id)
             OR EXISTS (
               SELECT 1 FROM approval_delegations ad
               WHERE ad.company_id = $1
                 AND ad.delegator_user_id = v.assigned_user_id
                 AND ad.delegate_user_id = $2
                 AND ad.is_active = TRUE
                 AND ad.valid_from <= NOW() AND ad.valid_to >= NOW()
                 AND (ad.document_type IS NULL OR ad.document_type = v.document_type)
             )
           )`,
        [companyId, userId]
      );

      const allOverdueRes = await client.query(
        `SELECT COUNT(DISTINCT request_id)::int AS company_overdue_count
         FROM v_pending_approval_tasks
         WHERE company_id = $1 AND is_overdue = TRUE`,
        [companyId]
      );

      return {
        ...countsRes.rows[0],
        ...overdueRes.rows[0],
        company_overdue_count: allOverdueRes.rows[0].company_overdue_count,
      };
    });
  }
}

module.exports = ApprovalRequest;