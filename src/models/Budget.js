// models/Budget.js
const { pool } = require('../config/pool');

const VALID_BUDGET_TYPES = ['operational', 'capital', 'project', 'department'];
const VALID_BUDGET_STATUSES = [
  'draft', 'pending_approval', 'approved', 'rejected', 'active', 'closed'
];

class Budget {
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['b.company_id = $1'];
    const params = [companyId];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`b.status = $${params.length}`);
    }
    if (filters.budget_type) {
      params.push(filters.budget_type);
      conditions.push(`b.budget_type = $${params.length}`);
    }
    if (filters.fiscal_year_id) {
      params.push(filters.fiscal_year_id);
      conditions.push(`b.fiscal_year_id = $${params.length}`);
    }

    const limit = filters.limit ? Math.min(Number(filters.limit), 100) : null;
    const offset = filters.page && limit ? (Number(filters.page) - 1) * limit : 0;

    let paginationSql = '';
    if (limit) {
      params.push(limit);
      paginationSql += ` LIMIT $${params.length}`;
      if (offset > 0) {
        params.push(offset);
        paginationSql += ` OFFSET $${params.length}`;
      }
    }

    const { rows } = await client.query(
      `SELECT
         b.*,
         fy.code AS fiscal_year_code,
         fy.name AS fiscal_year_name,
         cur.code AS currency_code,
         u_approved.name AS approved_by_name,
         u_created.name AS created_by_name,
         COALESCE(SUM(bi.budgeted_amount), 0) AS total_budgeted,
         COALESCE(SUM(bi.actual_amount), 0) AS total_actual
       FROM budgets b
       JOIN fiscal_years fy ON fy.id = b.fiscal_year_id
       JOIN currencies cur ON cur.id = b.currency_id
       LEFT JOIN users u_approved ON u_approved.id = b.approved_by
       LEFT JOIN users u_created ON u_created.id = b.created_by
       LEFT JOIN budget_items bi ON bi.budget_id = b.id
       WHERE ${conditions.join(' AND ')}
       GROUP BY b.id, fy.id, cur.id, u_approved.id, u_created.id
       ORDER BY b.created_at DESC${paginationSql}`,
      params
    );

    return rows;
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         b.*,
         fy.code AS fiscal_year_code,
         fy.name AS fiscal_year_name,
         cur.code AS currency_code,
         u_approved.name AS approved_by_name,
         u_created.name AS created_by_name
       FROM budgets b
       JOIN fiscal_years fy ON fy.id = b.fiscal_year_id
       JOIN currencies cur ON cur.id = b.currency_id
       LEFT JOIN users u_approved ON u_approved.id = b.approved_by
       LEFT JOIN users u_created ON u_created.id = b.created_by
       WHERE b.id = $1 AND b.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM budgets WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async create(companyId, payload, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO budgets (
         company_id, budget_number, fiscal_year_id, name, budget_type,
         start_date, end_date, total_budget, currency_id, exchange_rate,
         status, notes, created_by
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
       )
       RETURNING *`,
      [
        companyId,
        payload.budget_number,
        payload.fiscal_year_id,
        payload.name,
        payload.budget_type || 'operational',
        payload.start_date,
        payload.end_date,
        payload.total_budget || 0,
        payload.currency_id,
        payload.exchange_rate || 1,
        payload.status || 'draft',
        payload.notes || null,
        payload.created_by || null,
      ]
    );
    return rows[0];
  }

  static async update(companyId, id, patch, client = pool) {
    const allowedMap = {
      name: 'name',
      budget_type: 'budget_type',
      start_date: 'start_date',
      end_date: 'end_date',
      total_budget: 'total_budget',
      status: 'status',
      notes: 'notes',
    };

    const fields = [];
    const params = [];

    for (const [key, col] of Object.entries(allowedMap)) {
      if (patch[key] !== undefined) {
        params.push(patch[key]);
        fields.push(`${col} = $${params.length}`);
      }
    }

    if (!fields.length) {
      return this.findById(companyId, id, client);
    }

    fields.push('updated_at = NOW()');
    params.push(id, companyId);

    const { rows } = await client.query(
      `UPDATE budgets SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}
       RETURNING id`,
      params
    );

    if (!rows.length) return null;
    return this.findById(companyId, id, client);
  }

  static async remove(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM budgets WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId]
    );
    return Boolean(rows[0]);
  }
}

module.exports = Budget;
module.exports.VALID_BUDGET_TYPES = VALID_BUDGET_TYPES;
module.exports.VALID_BUDGET_STATUSES = VALID_BUDGET_STATUSES;