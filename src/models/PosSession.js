// models/PosSession.js
const { pool } = require('../config/pool');

const VALID_SESSION_STATUSES = ['open', 'closing', 'closed', 'cancelled'];

class PosSession {
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['ps.company_id = $1'];
    const params = [companyId];

    if (filters.status) {
      params.push(filters.status);
      conditions.push(`ps.status = $${params.length}`);
    }
    if (filters.cash_register_id) {
      params.push(filters.cash_register_id);
      conditions.push(`ps.cash_register_id = $${params.length}`);
    }

    const { rows } = await client.query(
      `SELECT
         ps.*,
         cr.name AS cash_register_name,
         u_opened.name AS opened_by_name,
         u_closed.name AS closed_by_name
       FROM pos_sessions ps
       JOIN cash_registers cr ON cr.id = ps.cash_register_id
       LEFT JOIN users u_opened ON u_opened.id = ps.opened_by
       LEFT JOIN users u_closed ON u_closed.id = ps.closed_by
       WHERE ${conditions.join(' AND ')}
       ORDER BY ps.opened_at DESC`,
      params
    );

    return rows;
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         ps.*,
         cr.name AS cash_register_name,
         u_opened.name AS opened_by_name,
         u_closed.name AS closed_by_name
       FROM pos_sessions ps
       JOIN cash_registers cr ON cr.id = ps.cash_register_id
       LEFT JOIN users u_opened ON u_opened.id = ps.opened_by
       LEFT JOIN users u_closed ON u_closed.id = ps.closed_by
       WHERE ps.id = $1 AND ps.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM pos_sessions WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async getOpenSession(companyId, cashRegisterId, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM pos_sessions
       WHERE company_id = $1 AND cash_register_id = $2 AND status = 'open'
       LIMIT 1`,
      [companyId, cashRegisterId]
    );
    return rows[0] || null;
  }

  static async create(companyId, payload, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO pos_sessions (
         company_id, cash_register_id, cash_register_shift_id,
         session_number, opened_by, opening_balance, status, notes
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        companyId,
        payload.cash_register_id,
        payload.cash_register_shift_id || null,
        payload.session_number,
        payload.opened_by,
        payload.opening_balance || 0,
        payload.status || 'open',
        payload.notes || null,
      ]
    );
    return rows[0];
  }

  static async close(companyId, id, payload, client = pool) {
    const { rows } = await client.query(
      `UPDATE pos_sessions
       SET status = 'closed',
           closing_balance = $3,
           expected_balance = $4,
           actual_balance = $5,
           closed_by = $6,
           closed_at = NOW(),
           notes = COALESCE(notes || E'\\n' || $7, $7),
           updated_at = NOW()
       WHERE id = $1 AND company_id = $2
       RETURNING *`,
      [
        id,
        companyId,
        payload.closing_balance,
        payload.expected_balance,
        payload.actual_balance,
        payload.closed_by,
        payload.notes || null,
      ]
    );
    return rows[0] || null;
  }

  static async addTransaction(companyId, id, total, client = pool) {
    const { rows } = await client.query(
      `UPDATE pos_sessions
       SET total_sales = total_sales + $3,
           total_transactions = total_transactions + 1,
           updated_at = NOW()
       WHERE id = $1 AND company_id = $2
       RETURNING *`,
      [id, companyId, total]
    );
    return rows[0] || null;
  }
}

module.exports = PosSession;
module.exports.VALID_SESSION_STATUSES = VALID_SESSION_STATUSES;