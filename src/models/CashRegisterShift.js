// models/CashRegisterShift.js
const {
  withTenantRead,
  round2,
  paginate,
} = require('../services/treasury/treasuryHelper');
const ApiError = require('../errors/ApiError');

class CashRegisterShift {
  static async list(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const { cash_register_id, status, opened_by, date_from, date_to, page = 1, limit = 20 } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit);

      const params = [companyId];
      const conds = ['s.company_id = $1'];

      if (cash_register_id) {
        params.push(cash_register_id);
        conds.push(`s.cash_register_id = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conds.push(`s.status = $${params.length}`);
      }
      if (opened_by) {
        params.push(opened_by);
        conds.push(`s.opened_by = $${params.length}`);
      }
      if (date_from) {
        params.push(date_from);
        conds.push(`s.opened_at::date >= $${params.length}`);
      }
      if (date_to) {
        params.push(date_to);
        conds.push(`s.opened_at::date <= $${params.length}`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT
           s.*,
           cr.name AS cash_register_name,
           cr.code AS cash_register_code,
           c.code  AS currency_code,
           c.symbol AS currency_symbol,
           uo.name AS opened_by_name,
           uc.name AS closed_by_name,
           ur.name AS reviewed_by_name
         FROM cash_register_shifts s
         JOIN cash_registers cr ON cr.id = s.cash_register_id AND cr.company_id = s.company_id
         JOIN currencies c ON c.id = cr.currency_id
         LEFT JOIN users uo ON uo.id = s.opened_by AND uo.company_id = s.company_id
         LEFT JOIN users uc ON uc.id = s.closed_by AND uc.company_id = s.company_id
         LEFT JOIN users ur ON ur.id = s.reviewed_by AND ur.company_id = s.company_id
         WHERE ${where}
         ORDER BY s.opened_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM cash_register_shifts s WHERE ${where}`,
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
      const r = await db.query(
        `SELECT
           s.*,
           cr.name AS cash_register_name,
           cr.code AS cash_register_code,
           cr.account_id AS cash_register_account_id,
           cr.currency_id,
           c.code  AS currency_code,
           c.symbol AS currency_symbol,
           uo.name AS opened_by_name,
           uc.name AS closed_by_name,
           ur.name AS reviewed_by_name
         FROM cash_register_shifts s
         JOIN cash_registers cr ON cr.id = s.cash_register_id AND cr.company_id = s.company_id
         JOIN currencies c ON c.id = cr.currency_id
         LEFT JOIN users uo ON uo.id = s.opened_by AND uo.company_id = s.company_id
         LEFT JOIN users uc ON uc.id = s.closed_by AND uc.company_id = s.company_id
         LEFT JOIN users ur ON ur.id = s.reviewed_by AND ur.company_id = s.company_id
         WHERE s.id = $1 AND s.company_id = $2`,
        [id, companyId]
      );
      return r.rows[0] || null;
    };
    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  static async findOpenByRegister(client, companyId, cashRegisterId) {
    const exec = async (db) => {
      const r = await db.query(
        `SELECT * FROM cash_register_shifts
         WHERE cash_register_id = $1 AND company_id = $2 AND status = 'open'
         LIMIT 1`,
        [cashRegisterId, companyId]
      );
      return r.rows[0] || null;
    };
    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  static async create(client, companyId, data) {
    const openBal = round2(data.opening_balance ?? 0);
    if (!Number.isFinite(openBal) || openBal < 0) {
      throw new ApiError(400, 'رصيد افتتاح الوردية لا يمكن أن يكون سالباً');
    }

    const r = await client.query(
      `INSERT INTO cash_register_shifts (
         company_id, cash_register_id, shift_number,
         opened_by, opening_balance, status, notes
       )
       VALUES ($1, $2, $3, $4, $5, 'open', $6)
       RETURNING *`,
      [
        companyId,
        data.cash_register_id,
        data.shift_number,
        data.opened_by,
        openBal,
        data.notes || null,
      ]
    );
    return r.rows[0];
  }

  /**
   * احتساب مجاميع السندات والتحويلات المرتبطة بالوردية
   */
  static async computeShiftTotals(client, companyId, shiftId) {
    const payRes = await client.query(
      `SELECT
         COALESCE(SUM(CASE WHEN payment_type = 'receive' THEN amount ELSE 0 END), 0)::numeric AS total_receipts,
         COALESCE(SUM(CASE WHEN payment_type IN ('pay', 'refund') THEN amount ELSE 0 END), 0)::numeric AS total_payments
       FROM payments
       WHERE company_id = $1
         AND cash_register_shift_id = $2
         AND status = 'confirmed'`,
      [companyId, shiftId]
    );

    const trfInRes = await client.query(
      `SELECT COALESCE(SUM(COALESCE(to_amount, amount)), 0)::numeric AS total_transfers_in
       FROM cash_transfers
       WHERE company_id = $1
         AND to_shift_id = $2
         AND status = 'confirmed'`,
      [companyId, shiftId]
    );

    const trfOutRes = await client.query(
      `SELECT COALESCE(SUM(amount), 0)::numeric AS total_transfers_out
       FROM cash_transfers
       WHERE company_id = $1
         AND from_shift_id = $2
         AND status IN ('in_transit', 'confirmed')`,
      [companyId, shiftId]
    );

    return {
      total_receipts: round2(payRes.rows[0].total_receipts),
      total_payments: round2(payRes.rows[0].total_payments),
      total_transfers_in: round2(trfInRes.rows[0].total_transfers_in),
      total_transfers_out: round2(trfOutRes.rows[0].total_transfers_out),
    };
  }
}

module.exports = CashRegisterShift;