// models/CrmActivity.js
const { pool } = require('../config/pool');

const VALID_ACTIVITY_TYPES = [
  'call', 'meeting', 'email', 'task',
  'demo', 'presentation', 'follow_up', 'other'
];

const VALID_ACTIVITY_STATUSES = ['scheduled', 'completed', 'cancelled', 'no_show'];

class CrmActivity {
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['ca.company_id = $1'];
    const params = [companyId];

    if (filters.activity_type) {
      params.push(filters.activity_type);
      conditions.push(`ca.activity_type = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status);
      conditions.push(`ca.status = $${params.length}`);
    }
    if (filters.lead_id) {
      params.push(filters.lead_id);
      conditions.push(`ca.lead_id = $${params.length}`);
    }
    if (filters.opportunity_id) {
      params.push(filters.opportunity_id);
      conditions.push(`ca.opportunity_id = $${params.length}`);
    }
    if (filters.customer_id) {
      params.push(filters.customer_id);
      conditions.push(`ca.customer_id = $${params.length}`);
    }
    if (filters.assigned_to) {
      params.push(filters.assigned_to);
      conditions.push(`ca.assigned_to = $${params.length}`);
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
         ca.*,
         u_assigned.name AS assigned_to_name,
         l.full_name AS lead_name,
         so.opportunity_name,
         c.name AS customer_name
       FROM crm_activities ca
       LEFT JOIN users u_assigned ON u_assigned.id = ca.assigned_to
       LEFT JOIN leads l ON l.id = ca.lead_id
       LEFT JOIN sales_opportunities so ON so.id = ca.opportunity_id
       LEFT JOIN customers c ON c.id = ca.customer_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY ca.activity_date DESC${paginationSql}`,
      params
    );

    return rows;
  }

  static async create(companyId, payload, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO crm_activities (
         company_id, activity_type, activity_date, duration_minutes,
         lead_id, opportunity_id, customer_id,
         subject, description, location, status, outcome, notes,
         assigned_to, created_by
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15
       )
       RETURNING *`,
      [
        companyId,
        payload.activity_type,
        payload.activity_date,
        payload.duration_minutes || null,
        payload.lead_id || null,
        payload.opportunity_id || null,
        payload.customer_id || null,
        payload.subject,
        payload.description || null,
        payload.location || null,
        payload.status || 'scheduled',
        payload.outcome || null,
        payload.notes || null,
        payload.assigned_to || null,
        payload.created_by || null,
      ]
    );
    return rows[0];
  }

  static async update(companyId, id, patch, client = pool) {
    const allowedMap = {
      activity_type: 'activity_type',
      activity_date: 'activity_date',
      duration_minutes: 'duration_minutes',
      subject: 'subject',
      description: 'description',
      location: 'location',
      status: 'status',
      outcome: 'outcome',
      notes: 'notes',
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

    if (!fields.length) return null;

    fields.push('updated_at = NOW()');
    params.push(id, companyId);

    await client.query(
      `UPDATE crm_activities SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}`,
      params
    );

    return this.findById(companyId, id, client);
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT ca.*, u_assigned.name AS assigned_to_name
       FROM crm_activities ca
       LEFT JOIN users u_assigned ON u_assigned.id = ca.assigned_to
       WHERE ca.id = $1 AND ca.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    return rows[0] || null;
  }
}

module.exports = CrmActivity;
module.exports.VALID_ACTIVITY_TYPES = VALID_ACTIVITY_TYPES;
module.exports.VALID_ACTIVITY_STATUSES = VALID_ACTIVITY_STATUSES;