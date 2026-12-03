// models/SalesOpportunity.js
const { pool } = require('../config/pool');

const VALID_OPP_STATUSES = ['open', 'won', 'lost', 'abandoned'];

class SalesOpportunity {
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['so.company_id = $1'];
    const params = [companyId];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`so.status = $${params.length}`);
    }
    if (filters.stage_id) {
      params.push(filters.stage_id);
      conditions.push(`so.stage_id = $${params.length}`);
    }
    if (filters.assigned_to) {
      params.push(filters.assigned_to);
      conditions.push(`so.assigned_to = $${params.length}`);
    }
    if (filters.customer_id) {
      params.push(filters.customer_id);
      conditions.push(`so.customer_id = $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${String(filters.search).trim()}%`);
      const p = params.length;
      conditions.push(
        `(so.opportunity_name ILIKE $${p} OR so.opportunity_number ILIKE $${p})`
      );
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
         so.*,
         os.stage_name,
         os.color AS stage_color,
         os.probability_percentage AS stage_probability,
         u_assigned.name AS assigned_to_name,
         c.name AS customer_name,
         l.full_name AS lead_name
       FROM sales_opportunities so
       JOIN opportunity_stages os ON os.id = so.stage_id
       LEFT JOIN users u_assigned ON u_assigned.id = so.assigned_to
       LEFT JOIN customers c ON c.id = so.customer_id
       LEFT JOIN leads l ON l.id = so.lead_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY so.created_at DESC${paginationSql}`,
      params
    );

    return rows;
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         so.*,
         os.stage_name,
         os.color AS stage_color,
         os.probability_percentage AS stage_probability,
         u_assigned.name AS assigned_to_name,
         c.name AS customer_name,
         l.full_name AS lead_name
       FROM sales_opportunities so
       JOIN opportunity_stages os ON os.id = so.stage_id
       LEFT JOIN users u_assigned ON u_assigned.id = so.assigned_to
       LEFT JOIN customers c ON c.id = so.customer_id
       LEFT JOIN leads l ON l.id = so.lead_id
       WHERE so.id = $1 AND so.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM sales_opportunities WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async create(companyId, payload, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO sales_opportunities (
         company_id, opportunity_number, opportunity_name,
         lead_id, customer_id, stage_id,
         expected_revenue, currency_id, exchange_rate, probability_percentage,
         expected_close_date, description, deal_type, status,
         assigned_to, created_by
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
       )
       RETURNING *`,
      [
        companyId,
        payload.opportunity_number,
        payload.opportunity_name,
        payload.lead_id || null,
        payload.customer_id || null,
        payload.stage_id,
        payload.expected_revenue || 0,
        payload.currency_id,
        payload.exchange_rate || 1,
        payload.probability_percentage || 50,
        payload.expected_close_date || null,
        payload.description || null,
        payload.deal_type || null,
        payload.status || 'open',
        payload.assigned_to,
        payload.created_by || null,
      ]
    );
    return rows[0];
  }

  static async update(companyId, id, patch, client = pool) {
    const allowedMap = {
      opportunity_name: 'opportunity_name',
      lead_id: 'lead_id',
      customer_id: 'customer_id',
      stage_id: 'stage_id',
      expected_revenue: 'expected_revenue',
      probability_percentage: 'probability_percentage',
      expected_close_date: 'expected_close_date',
      actual_close_date: 'actual_close_date',
      description: 'description',
      deal_type: 'deal_type',
      status: 'status',
      loss_reason: 'loss_reason',
      win_reason: 'win_reason',
      assigned_to: 'assigned_to',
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
      `UPDATE sales_opportunities SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}
       RETURNING id`,
      params
    );

    if (!rows.length) return null;
    return this.findById(companyId, id, client);
  }

  static async remove(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM sales_opportunities WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId]
    );
    return Boolean(rows[0]);
  }
}

module.exports = SalesOpportunity;
module.exports.VALID_OPP_STATUSES = VALID_OPP_STATUSES;