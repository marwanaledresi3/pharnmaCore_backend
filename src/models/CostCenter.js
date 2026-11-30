// models/CostCenter.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

const VALID_CENTER_TYPES = [
  'general',
  'department',
  'project',
  'production_line',
  'service_contract',
  'branch',
];

class CostCenter {
  static async list(companyId, { center_type, is_active, is_postable, branch_id, department_id, search } = {}) {
    const params = [companyId];
    const conds = ['cc.company_id = $1'];

    if (center_type) {
      params.push(center_type);
      conds.push(`cc.center_type = $${params.length}`);
    }
    if (is_active !== undefined) {
      params.push(is_active);
      conds.push(`cc.is_active = $${params.length}`);
    }
    if (is_postable !== undefined) {
      params.push(is_postable);
      conds.push(`cc.is_postable = $${params.length}`);
    }
    if (branch_id) {
      params.push(branch_id);
      conds.push(`cc.branch_id = $${params.length}`);
    }
    if (department_id) {
      params.push(department_id);
      conds.push(`cc.department_id = $${params.length}`);
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      const p = params.length;
      conds.push(`(cc.code ILIKE $${p} OR cc.name ILIKE $${p} OR cc.name_en ILIKE $${p})`);
    }

    const { rows } = await pool.query(
      `SELECT
         cc.*,
         pcc.code AS parent_code,
         pcc.name AS parent_name,
         b.name AS branch_name,
         d.name AS department_name,
         e.full_name AS manager_name,
         EXISTS (
           SELECT 1 FROM cost_centers c2 WHERE c2.parent_id = cc.id
         ) AS has_children
       FROM cost_centers cc
       LEFT JOIN cost_centers pcc ON pcc.id = cc.parent_id
       LEFT JOIN branches b ON b.id = cc.branch_id
       LEFT JOIN departments d ON d.id = cc.department_id
       LEFT JOIN employees e ON e.id = cc.manager_employee_id
       WHERE ${conds.join(' AND ')}
       ORDER BY cc.code ASC, cc.name ASC`,
      params
    );

    return rows;
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         cc.*,
         pcc.code AS parent_code,
         pcc.name AS parent_name,
         b.name AS branch_name,
         d.name AS department_name,
         e.full_name AS manager_name,
         EXISTS (
           SELECT 1 FROM cost_centers c2 WHERE c2.parent_id = cc.id
         ) AS has_children
       FROM cost_centers cc
       LEFT JOIN cost_centers pcc ON pcc.id = cc.parent_id
       LEFT JOIN branches b ON b.id = cc.branch_id
       LEFT JOIN departments d ON d.id = cc.department_id
       LEFT JOIN employees e ON e.id = cc.manager_employee_id
       WHERE cc.id = $1 AND cc.company_id = $2`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async create(client, companyId, userId, data) {
    const centerType = data.center_type || 'general';
    if (!VALID_CENTER_TYPES.includes(centerType)) {
      throw new ApiError(400, `Invalid center_type: ${centerType}`);
    }

    if (data.parent_id) {
      const p = await client.query(
        `SELECT id FROM cost_centers WHERE id = $1 AND company_id = $2`,
        [data.parent_id, companyId]
      );
      if (!p.rowCount) throw new ApiError(400, 'مركز التكلفة الأب غير موجود في هذه الشركة');
    }

    const { rows } = await client.query(
      `INSERT INTO cost_centers (
         company_id, code, name, name_en, parent_id, center_type,
         branch_id, department_id, manager_employee_id,
         is_postable, is_active, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       RETURNING *`,
      [
        companyId,
        data.code.trim(),
        data.name.trim(),
        data.name_en ? data.name_en.trim() : null,
        data.parent_id || null,
        centerType,
        data.branch_id || null,
        data.department_id || null,
        data.manager_employee_id || null,
        data.is_postable !== undefined ? Boolean(data.is_postable) : true,
        data.is_active !== undefined ? Boolean(data.is_active) : true,
        data.notes || null,
        userId || null,
      ]
    );

    // إذا أصبح الأب لديه طفل، يُفضل ضبط is_postable=false للأب ما لم يكن عليه حركات
    if (data.parent_id) {
      await client.query(
        `UPDATE cost_centers SET is_postable = FALSE
         WHERE id = $1 AND company_id = $2 AND is_postable = TRUE
           AND NOT EXISTS (SELECT 1 FROM journal_entry_lines WHERE cost_center_id = $1)`,
        [data.parent_id, companyId]
      );
    }

    return rows[0];
  }

  static async update(client, companyId, id, payload) {
    const allowed = [
      'code', 'name', 'name_en', 'parent_id', 'center_type',
      'branch_id', 'department_id', 'manager_employee_id',
      'is_postable', 'is_active', 'notes',
    ];

    if (payload.parent_id && payload.parent_id === id) {
      throw new ApiError(400, 'لا يمكن أن يكون مركز التكلفة أباً لنفسه');
    }

    if (payload.parent_id) {
      // منع الدورات الهرمية (cycle detection)
      const cycle = await client.query(
        `WITH RECURSIVE tree AS (
           SELECT id, parent_id FROM cost_centers WHERE id = $1 AND company_id = $2
           UNION ALL
           SELECT cc.id, cc.parent_id FROM cost_centers cc
           JOIN tree t ON t.parent_id = cc.id
         )
         SELECT 1 FROM tree WHERE id = $3 LIMIT 1`,
        [payload.parent_id, companyId, id]
      );
      if (cycle.rowCount) {
        throw new ApiError(400, 'تحديد هذا الأب يسبب حلقة دائرية في شجرة مراكز التكلفة');
      }
    }

    if (payload.is_postable === true) {
      const hasChildren = await client.query(
        `SELECT 1 FROM cost_centers WHERE parent_id = $1 AND is_active = TRUE LIMIT 1`,
        [id]
      );
      if (hasChildren.rowCount) {
        throw new ApiError(400, 'لا يمكن تفعيل الترحيل على مركز تكلفة رئيسي لديه مراكز فرعية نشطة');
      }
    }

    const fields = [];
    const params = [];
    for (const k of allowed) {
      if (payload[k] !== undefined) {
        params.push(payload[k]);
        fields.push(`${k} = $${params.length}`);
      }
    }
    if (!fields.length) return null;

    params.push(id, companyId);
    const { rows } = await client.query(
      `UPDATE cost_centers SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}
       RETURNING *`,
      params
    );
    return rows[0] || null;
  }

  static async delete(client, companyId, id) {
    const childCheck = await client.query(
      `SELECT 1 FROM cost_centers WHERE parent_id = $1 LIMIT 1`,
      [id]
    );
    if (childCheck.rowCount) {
      throw new ApiError(400, 'لا يمكن حذف مركز تكلفة لديه مراكز فرعية');
    }

    const usageCheck = await client.query(
      `SELECT 1 FROM journal_entry_lines WHERE cost_center_id = $1
       UNION ALL SELECT 1 FROM expenses WHERE cost_center_id = $1
       UNION ALL SELECT 1 FROM purchase_orders WHERE default_cost_center_id = $1
       UNION ALL SELECT 1 FROM purchase_order_items WHERE cost_center_id = $1
       UNION ALL SELECT 1 FROM sales_orders WHERE default_cost_center_id = $1
       UNION ALL SELECT 1 FROM sales_order_items WHERE cost_center_id = $1
       UNION ALL SELECT 1 FROM invoice_items WHERE cost_center_id = $1
       UNION ALL SELECT 1 FROM employees WHERE default_cost_center_id = $1
       UNION ALL SELECT 1 FROM fixed_assets WHERE cost_center_id = $1
       UNION ALL SELECT 1 FROM custodies WHERE cost_center_id = $1
       LIMIT 1`,
      [id]
    );
    if (usageCheck.rowCount) {
      throw new ApiError(400, 'لا يمكن حذف مركز التكلفة لارتباطه بعمليات أو مستندات مسجلة');
    }

    const { rowCount } = await client.query(
      `DELETE FROM cost_centers WHERE id = $1 AND company_id = $2`,
      [id, companyId]
    );
    return rowCount > 0;
  }

  static async getSummaryReport(companyId, { date_from, date_to } = {}) {
    const params = [companyId];
    const dateConds = [];
    if (date_from) {
      params.push(date_from);
      dateConds.push(`je.entry_date >= $${params.length}`);
    }
    if (date_to) {
      params.push(date_to);
      dateConds.push(`je.entry_date <= $${params.length}`);
    }
    const dateFilter = dateConds.length ? `AND ${dateConds.join(' AND ')}` : '';

    const { rows } = await pool.query(
      `SELECT
         cc.id,
         cc.code,
         cc.name,
         cc.center_type,
         cc.parent_id,
         COALESCE(SUM(jel.debit), 0)::numeric AS total_debit,
         COALESCE(SUM(jel.credit), 0)::numeric AS total_credit,
         COALESCE(SUM(jel.debit - jel.credit), 0)::numeric AS net_balance,
         COUNT(jel.id)::int AS lines_count
       FROM cost_centers cc
       LEFT JOIN journal_entry_lines jel ON jel.cost_center_id = cc.id
       LEFT JOIN journal_entries je
         ON je.id = jel.journal_entry_id
        AND je.company_id = cc.company_id
        AND je.status = 'posted'
        ${dateFilter}
       WHERE cc.company_id = $1
       GROUP BY cc.id, cc.code, cc.name, cc.center_type, cc.parent_id
       ORDER BY cc.code ASC`,
      params
    );
    return rows;
  }
}

module.exports = CostCenter;
module.exports.VALID_CENTER_TYPES = VALID_CENTER_TYPES;