// models/ProjectMaterialIssue.js
const { pool } = require('../config/pool');

const VALID_ISSUE_TYPES = ['issue', 'return'];
const VALID_ISSUE_STATUSES = ['draft', 'posted', 'cancelled'];

class ProjectMaterialIssue {
  static VALID_ISSUE_TYPES = VALID_ISSUE_TYPES;
  static VALID_ISSUE_STATUSES = VALID_ISSUE_STATUSES;

  /**
   * جلب قائمة مستندات صرف/مرتجع مواد الموقع مع دعم الفلترة والترقيم
   */
  static async list(companyId, filters = {}, client = pool) {
    const safeLimit = Math.min(Math.max(Number(filters.limit) || 20, 1), 100);
    const safePage = Math.max(Number(filters.page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = ['pmi.company_id = $1'];

    if (filters.project_id) {
      params.push(filters.project_id);
      conds.push(`pmi.project_id = $${params.length}`);
    }

    if (filters.issue_type) {
      params.push(filters.issue_type);
      conds.push(`pmi.issue_type = $${params.length}`);
    }

    if (filters.status) {
      params.push(filters.status);
      conds.push(`pmi.status = $${params.length}`);
    }

    const where = conds.join(' AND ');

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total
       FROM project_material_issues pmi
       WHERE ${where}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const listParams = [...params, safeLimit, offset];
    const { rows } = await client.query(
      `SELECT
         pmi.*,
         p.project_number,
         p.name AS project_name,
         pp.name AS phase_name,
         w.name AS warehouse_name,
         je.entry_number_display AS journal_entry_number
       FROM project_material_issues pmi
       JOIN projects p
         ON p.id = pmi.project_id
        AND p.company_id = pmi.company_id
       LEFT JOIN project_phases pp
         ON pp.id = pmi.phase_id
        AND pp.company_id = pmi.company_id
       JOIN warehouses w
         ON w.id = pmi.warehouse_id
        AND w.company_id = pmi.company_id
       LEFT JOIN journal_entries je
         ON je.id = pmi.journal_entry_id
        AND je.company_id = pmi.company_id
       WHERE ${where}
       ORDER BY pmi.issue_date DESC, pmi.created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );

    return {
      items: rows,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        pages: Math.ceil(total / safeLimit),
      },
    };
  }

  /**
   * جلب مستند صرف/مرتجع محدد بالمعرّف مع بنوده وتفاصيل المشروع والمرحلة والمستودع والقيد
   */
  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         pmi.*,
         p.project_number,
         p.name AS project_name,
         pp.name AS phase_name,
         w.name AS warehouse_name,
         je.entry_number_display AS journal_entry_number
       FROM project_material_issues pmi
       JOIN projects p
         ON p.id = pmi.project_id
        AND p.company_id = pmi.company_id
       LEFT JOIN project_phases pp
         ON pp.id = pmi.phase_id
        AND pp.company_id = pmi.company_id
       JOIN warehouses w
         ON w.id = pmi.warehouse_id
        AND w.company_id = pmi.company_id
       LEFT JOIN journal_entries je
         ON je.id = pmi.journal_entry_id
        AND je.company_id = pmi.company_id
       WHERE pmi.id = $1 AND pmi.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const issue = rows[0] || null;
    if (!issue) return null;

    const itemsRes = await client.query(
      `SELECT
         pmii.*,
         pr.sku AS product_sku,
         pr.name AS product_name,
         pb.batch_number,
         boq.item_code AS boq_item_code
       FROM project_material_issue_items pmii
       JOIN products pr
         ON pr.id = pmii.product_id
        AND pr.company_id = pmii.company_id
       LEFT JOIN product_batches pb
         ON pb.id = pmii.batch_id
        AND pb.company_id = pmii.company_id
       LEFT JOIN project_boq_items boq
         ON boq.id = pmii.boq_item_id
        AND boq.company_id = pmii.company_id
       WHERE pmii.issue_id = $1 AND pmii.company_id = $2
       ORDER BY pmii.id ASC`,
      [id, companyId]
    );

    return {
      ...issue,
      items: itemsRes.rows,
    };
  }

  /**
   * قفل سجل مستند مواد داخل معاملة
   */
  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT *
       FROM project_material_issues
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  /**
   * إنشاء مستند صرف/مرتجع مواد جديد مع بنوده
   */
  static async createWithItems(companyId, data = {}, items = [], client = pool) {
    const { rows } = await client.query(
      `INSERT INTO project_material_issues (
         company_id, issue_number, project_id, phase_id, warehouse_id,
         issue_type, issue_date, requested_by_emp, status, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING *`,
      [
        companyId,
        data.issue_number,
        data.project_id,
        data.phase_id || null,
        data.warehouse_id,
        data.issue_type || 'issue',
        data.issue_date,
        data.requested_by_emp || null,
        data.status || 'draft',
        data.notes || null,
        data.created_by,
      ]
    );

    const issue = rows[0];

    for (const item of items) {
      await client.query(
        `INSERT INTO project_material_issue_items (
           company_id, issue_id, boq_item_id, product_id, batch_id,
           unit_id, conversion_factor, quantity, base_quantity, unit_cost, total_cost
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          companyId,
          issue.id,
          item.boq_item_id || null,
          item.product_id,
          item.batch_id || null,
          item.unit_id || null,
          item.conversion_factor ?? 1,
          item.quantity,
          item.base_quantity,
          item.unit_cost ?? 0,
          item.total_cost ?? 0,
        ]
      );
    }

    return issue;
  }

  /**
   * إلغاء مستند مسودة غير مرحّل
   */
  static async cancelDraft(companyId, id, client = pool) {
    const { rows } = await client.query(
      `UPDATE project_material_issues
          SET status = 'cancelled',
              updated_at = NOW()
        WHERE id = $1
          AND company_id = $2
          AND status = 'draft'
        RETURNING *`,
      [id, companyId]
    );
    return rows[0] || null;
  }
}

module.exports = ProjectMaterialIssue;