// models/ApprovalWorkflow.js
const { withTenantRead, paginate } = require('../services/treasury/treasuryHelper');

const VALID_DOCUMENT_TYPES = [
  'purchase_request', 'purchase_order', 'purchase_invoice', 'purchase_return',
  'sales_quote', 'sales_order', 'sales_discount', 'sales_return',
  'expense', 'payment', 'cash_transfer', 'cash_shift_close',
  'stock_adjustment', 'stock_scrap', 'credit_note', 'debit_note',
  'journal_entry', 'payroll_run', 'leave_request', 'employee_advance', 'custom',
  'bom', 'production_order',
  'service_contract', 'work_order',
  'project_budget', 'progress_claim', 'subcontractor_contract', 'subcontractor_bill',
];

class ApprovalWorkflow {
  static async list(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const { document_type, is_active, search, page = 1, limit = 50 } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit, 100);

      const params = [companyId];
      const conds = ['w.company_id = $1'];

      if (document_type) {
        params.push(document_type);
        conds.push(`w.document_type = $${params.length}`);
      }
      if (is_active !== undefined) {
        params.push(is_active === true || is_active === 'true');
        conds.push(`w.is_active = $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const p = params.length;
        conds.push(`(w.name ILIKE $${p} OR w.code ILIKE $${p})`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT
           w.*,
           u.name AS created_by_name,
           (SELECT COUNT(*)::int FROM approval_workflow_steps s WHERE s.workflow_id = w.id AND s.is_active = TRUE) AS steps_count,
           (SELECT COUNT(*)::int FROM approval_workflow_conditions c WHERE c.workflow_id = w.id) AS conditions_count
         FROM approval_workflows w
         LEFT JOIN users u ON u.id = w.created_by
         WHERE ${where}
         ORDER BY w.document_type ASC, w.priority ASC, w.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM approval_workflows w WHERE ${where}`,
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
      const wRes = await db.query(
        `SELECT w.*, u.name AS created_by_name
         FROM approval_workflows w
         LEFT JOIN users u ON u.id = w.created_by
         WHERE w.id = $1 AND w.company_id = $2`,
        [id, companyId]
      );
      if (!wRes.rowCount) return null;

      const [condRes, stepsRes] = await Promise.all([
        db.query(
          `SELECT * FROM approval_workflow_conditions
           WHERE workflow_id = $1 AND company_id = $2
           ORDER BY created_at ASC`,
          [id, companyId]
        ),
        db.query(
          `SELECT s.*,
                  u.name AS approver_user_name,
                  r.name AS approver_role_name
           FROM approval_workflow_steps s
           LEFT JOIN users u ON u.id = s.approver_user_id
           LEFT JOIN roles r ON r.id = s.approver_role_id
           WHERE s.workflow_id = $1 AND s.company_id = $2
           ORDER BY s.step_order ASC, s.created_at ASC`,
          [id, companyId]
        ),
      ]);

      return {
        ...wRes.rows[0],
        conditions: condRes.rows,
        steps: stepsRes.rows,
      };
    };
    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  static async findActiveByDocumentType(client, companyId, documentType) {
    const wfRes = await client.query(
      `SELECT * FROM approval_workflows
       WHERE company_id = $1 AND document_type = $2 AND is_active = TRUE
       ORDER BY priority ASC, created_at ASC`,
      [companyId, documentType]
    );
    if (!wfRes.rowCount) return [];

    const workflowIds = wfRes.rows.map((w) => w.id);
    const [condRes, stepRes] = await Promise.all([
      client.query(
        `SELECT * FROM approval_workflow_conditions
         WHERE company_id = $1 AND workflow_id = ANY($2::uuid[])
         ORDER BY created_at ASC`,
        [companyId, workflowIds]
      ),
      client.query(
        `SELECT * FROM approval_workflow_steps
         WHERE company_id = $1 AND workflow_id = ANY($2::uuid[]) AND is_active = TRUE
         ORDER BY step_order ASC, created_at ASC`,
        [companyId, workflowIds]
      ),
    ]);

    return wfRes.rows.map((w) => ({
      ...w,
      conditions: condRes.rows.filter((c) => c.workflow_id === w.id),
      steps: stepRes.rows.filter((s) => s.workflow_id === w.id),
    }));
  }
}

module.exports = ApprovalWorkflow;
module.exports.VALID_DOCUMENT_TYPES = VALID_DOCUMENT_TYPES;