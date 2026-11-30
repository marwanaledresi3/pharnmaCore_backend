// models/WorkCenter.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

const VALID_WC_TYPES = [
  'machine',
  'assembly_line',
  'manual_station',
  'quality_lab',
  'packaging',
];

class WorkCenter {
  static async list(companyId, { work_center_type, is_active, branch_id, search } = {}) {
    const params = [companyId];
    const conds = ['wc.company_id = $1'];

    if (work_center_type) {
      params.push(work_center_type);
      conds.push(`wc.work_center_type = $${params.length}`);
    }
    if (is_active !== undefined) {
      params.push(is_active);
      conds.push(`wc.is_active = $${params.length}`);
    }
    if (branch_id) {
      params.push(branch_id);
      conds.push(`wc.branch_id = $${params.length}`);
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      const p = params.length;
      conds.push(`(wc.code ILIKE $${p} OR wc.name ILIKE $${p} OR wc.name_en ILIKE $${p})`);
    }

    const { rows } = await pool.query(
      `SELECT
         wc.*,
         b.name AS branch_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         wip.code AS wip_account_code,
         wip.name AS wip_account_name,
         ovh.code AS overhead_account_code,
         ovh.name AS overhead_account_name
       FROM work_centers wc
       LEFT JOIN branches b ON b.id = wc.branch_id
       LEFT JOIN cost_centers cc ON cc.id = wc.cost_center_id
       LEFT JOIN chart_of_accounts wip ON wip.id = wc.wip_account_id
       LEFT JOIN chart_of_accounts ovh ON ovh.id = wc.overhead_account_id
       WHERE ${conds.join(' AND ')}
       ORDER BY wc.code ASC, wc.name ASC`,
      params
    );

    return rows;
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         wc.*,
         b.name AS branch_name,
         cc.code AS cost_center_code,
         cc.name AS cost_center_name,
         wip.code AS wip_account_code,
         wip.name AS wip_account_name,
         ovh.code AS overhead_account_code,
         ovh.name AS overhead_account_name
       FROM work_centers wc
       LEFT JOIN branches b ON b.id = wc.branch_id
       LEFT JOIN cost_centers cc ON cc.id = wc.cost_center_id
       LEFT JOIN chart_of_accounts wip ON wip.id = wc.wip_account_id
       LEFT JOIN chart_of_accounts ovh ON ovh.id = wc.overhead_account_id
       WHERE wc.id = $1 AND wc.company_id = $2`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async create(client, companyId, userId, data) {
    const wcType = data.work_center_type || 'machine';
    if (!VALID_WC_TYPES.includes(wcType)) {
      throw new ApiError(400, `Invalid work_center_type: ${wcType}`);
    }

    const { rows } = await client.query(
      `INSERT INTO work_centers (
         company_id, code, name, name_en, work_center_type,
         branch_id, cost_center_id,
         hourly_labor_rate, hourly_overhead_rate, capacity_per_hour,
         wip_account_id, overhead_account_id, is_active, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        companyId,
        data.code.trim(),
        data.name.trim(),
        data.name_en ? data.name_en.trim() : null,
        wcType,
        data.branch_id || null,
        data.cost_center_id || null,
        Number(data.hourly_labor_rate || 0),
        Number(data.hourly_overhead_rate || 0),
        data.capacity_per_hour !== undefined && data.capacity_per_hour !== null
          ? Number(data.capacity_per_hour)
          : 1,
        data.wip_account_id || null,
        data.overhead_account_id || null,
        data.is_active !== undefined ? Boolean(data.is_active) : true,
        data.notes || null,
        userId || null,
      ]
    );

    return rows[0];
  }

  static async update(client, companyId, id, payload) {
    if (payload.work_center_type !== undefined && !VALID_WC_TYPES.includes(payload.work_center_type)) {
      throw new ApiError(400, `Invalid work_center_type: ${payload.work_center_type}`);
    }

    const allowed = [
      'code', 'name', 'name_en', 'work_center_type',
      'branch_id', 'cost_center_id',
      'hourly_labor_rate', 'hourly_overhead_rate', 'capacity_per_hour',
      'wip_account_id', 'overhead_account_id', 'is_active', 'notes',
    ];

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
      `UPDATE work_centers SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}
       RETURNING *`,
      params
    );
    return rows[0] || null;
  }

  static async delete(client, companyId, id) {
    const refs = await client.query(
      `SELECT 1 FROM boms WHERE default_work_center_id = $1
       UNION ALL SELECT 1 FROM bom_operations WHERE work_center_id = $1
       UNION ALL SELECT 1 FROM production_orders WHERE work_center_id = $1
       UNION ALL SELECT 1 FROM production_labor_overhead_logs WHERE work_center_id = $1
       LIMIT 1`,
      [id]
    );
    if (refs.rowCount) {
      throw new ApiError(400, 'لا يمكن حذف مركز العمل لارتباطه بقوائم مواد أو أوامر إنتاج');
    }

    const { rowCount } = await client.query(
      `DELETE FROM work_centers WHERE id = $1 AND company_id = $2`,
      [id, companyId]
    );
    return rowCount > 0;
  }
}

module.exports = WorkCenter;
module.exports.VALID_WC_TYPES = VALID_WC_TYPES;