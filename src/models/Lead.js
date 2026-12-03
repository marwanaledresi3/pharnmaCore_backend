// models/Lead.js
const { pool } = require('../config/pool');

const VALID_LEAD_SOURCES = [
  'website', 'referral', 'cold_call', 'event',
  'social_media', 'advertisement', 'email_campaign',
  'partner', 'other'
];

const VALID_LEAD_STATUSES = [
  'new', 'contacted', 'qualified', 'unqualified',
  'nurturing', 'converted', 'lost'
];

const VALID_PRIORITIES = ['low', 'medium', 'high', 'urgent'];

class Lead {
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['l.company_id = $1'];
    const params = [companyId];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`l.lead_status = $${params.length}`);
    }
    if (filters.priority) {
      params.push(filters.priority);
      conditions.push(`l.priority = $${params.length}`);
    }
    if (filters.lead_source) {
      params.push(filters.lead_source);
      conditions.push(`l.lead_source = $${params.length}`);
    }
    if (filters.assigned_to) {
      params.push(filters.assigned_to);
      conditions.push(`l.assigned_to = $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${String(filters.search).trim()}%`);
      const p = params.length;
      conditions.push(
        `(l.full_name ILIKE $${p} OR l.company_name ILIKE $${p} OR l.email ILIKE $${p} OR l.phone ILIKE $${p})`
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
         l.*,
         u_assigned.name AS assigned_to_name,
         u_created.name AS created_by_name,
         c.name AS converted_customer_name
       FROM leads l
       LEFT JOIN users u_assigned ON u_assigned.id = l.assigned_to
       LEFT JOIN users u_created ON u_created.id = l.created_by
       LEFT JOIN customers c ON c.id = l.converted_to_customer_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY l.created_at DESC${paginationSql}`,
      params
    );

    return rows;
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         l.*,
         u_assigned.name AS assigned_to_name,
         u_created.name AS created_by_name,
         c.name AS converted_customer_name
       FROM leads l
       LEFT JOIN users u_assigned ON u_assigned.id = l.assigned_to
       LEFT JOIN users u_created ON u_created.id = l.created_by
       LEFT JOIN customers c ON c.id = l.converted_to_customer_id
       WHERE l.id = $1 AND l.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM leads WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async create(companyId, payload, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO leads (
         company_id, lead_number, lead_source, lead_status, priority,
         first_name, last_name, company_name, email, phone, mobile, address,
         industry, company_size, annual_revenue, website, notes,
         assigned_to, created_by, lead_score, next_follow_up_date
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17,
         $18, $19, $20, $21
       )
       RETURNING *`,
      [
        companyId,
        payload.lead_number,
        payload.lead_source,
        payload.lead_status || 'new',
        payload.priority || 'medium',
        payload.first_name,
        payload.last_name || null,
        payload.company_name || null,
        payload.email || null,
        payload.phone || null,
        payload.mobile || null,
        payload.address || null,
        payload.industry || null,
        payload.company_size || null,
        payload.annual_revenue || null,
        payload.website || null,
        payload.notes || null,
        payload.assigned_to || null,
        payload.created_by || null,
        payload.lead_score || 0,
        payload.next_follow_up_date || null,
      ]
    );
    return rows[0];
  }

  static async update(companyId, id, patch, client = pool) {
    const allowedMap = {
      lead_source: 'lead_source',
      lead_status: 'lead_status',
      priority: 'priority',
      first_name: 'first_name',
      last_name: 'last_name',
      company_name: 'company_name',
      email: 'email',
      phone: 'phone',
      mobile: 'mobile',
      address: 'address',
      industry: 'industry',
      company_size: 'company_size',
      annual_revenue: 'annual_revenue',
      website: 'website',
      notes: 'notes',
      assigned_to: 'assigned_to',
      lead_score: 'lead_score',
      next_follow_up_date: 'next_follow_up_date',
      last_contact_date: 'last_contact_date',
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
      `UPDATE leads SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}
       RETURNING id`,
      params
    );

    if (!rows.length) return null;
    return this.findById(companyId, id, client);
  }

  static async markConverted(companyId, id, customerId, userId, client = pool) {
    const { rows } = await client.query(
      `UPDATE leads
       SET lead_status = 'converted',
           converted_to_customer_id = $3,
           converted_at = NOW(),
           converted_by = $4,
           updated_at = NOW()
       WHERE id = $1 AND company_id = $2
       RETURNING *`,
      [id, companyId, customerId, userId]
    );
    return rows[0] || null;
  }

  static async remove(companyId, id, client = pool) {
    const { rows } = await client.query(
      `DELETE FROM leads WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId]
    );
    return Boolean(rows[0]);
  }
}

module.exports = Lead;
module.exports.VALID_LEAD_SOURCES = VALID_LEAD_SOURCES;
module.exports.VALID_LEAD_STATUSES = VALID_LEAD_STATUSES;
module.exports.VALID_PRIORITIES = VALID_PRIORITIES;