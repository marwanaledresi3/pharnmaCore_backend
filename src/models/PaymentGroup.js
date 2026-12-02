// models/PaymentGroup.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

const VALID_DIRECTIONS = ['in', 'out'];
const VALID_PARTY_TYPES = ['customer', 'supplier'];
const VALID_STATUSES = ['draft', 'confirmed', 'cancelled'];

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

class PaymentGroup {
  /**
   * إنشاء مجموعة دفع (Header فقط — البنود والأهداف تُضاف منفصلة)
   */
  static async createHeader(client, companyId, data) {
    const {
      group_number,
      group_date = new Date().toISOString().slice(0, 10),
      direction,
      party_type,
      customer_id = null,
      supplier_id = null,
      currency_id,
      exchange_rate = 1,
      total_amount,
      invoice_id = null,
      notes = null,
      idempotency_key = null,
      created_by,
    } = data;

    if (!VALID_DIRECTIONS.includes(direction)) {
      throw new ApiError(400, `direction غير صالح: ${direction}`);
    }
    if (!VALID_PARTY_TYPES.includes(party_type)) {
      throw new ApiError(400, `party_type غير صالح: ${party_type}`);
    }
    if (party_type === 'customer' && !customer_id) {
      throw new ApiError(400, 'customer_id مطلوب عندما party_type = customer');
    }
    if (party_type === 'supplier' && !supplier_id) {
      throw new ApiError(400, 'supplier_id مطلوب عندما party_type = supplier');
    }
    if (!currency_id) {
      throw new ApiError(400, 'currency_id مطلوب');
    }
    const amt = round2(total_amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new ApiError(400, `total_amount غير صالح: ${total_amount}`);
    }

    const r = await client.query(
      `INSERT INTO payment_groups (
        company_id, group_number, group_date, direction, party_type,
        customer_id, supplier_id, currency_id, exchange_rate, total_amount,
        invoice_id, notes, idempotency_key, created_by, status
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'draft')
      RETURNING *`,
      [
        companyId,
        group_number,
        group_date,
        direction,
        party_type,
        customer_id || null,
        supplier_id || null,
        currency_id,
        Number(exchange_rate) > 0 ? Number(exchange_rate) : 1,
        amt,
        invoice_id || null,
        notes || null,
        idempotency_key || null,
        created_by || null,
      ]
    );
    return r.rows[0];
  }

  static async findById(client, companyId, id) {
    const executor = client || pool;
    const r = await executor.query(
      `SELECT
         pg.*,
         c.name AS customer_name,
         c.code AS customer_code,
         s.name AS supplier_name,
         s.code AS supplier_code,
         cu.code AS currency_code,
         cu.symbol AS currency_symbol,
         i.invoice_number AS target_invoice_number,
         u.name AS created_by_name,
         uc.name AS confirmed_by_name,
         ux.name AS cancelled_by_name
       FROM payment_groups pg
       LEFT JOIN customers c ON c.id = pg.customer_id
       LEFT JOIN suppliers s ON s.id = pg.supplier_id
       LEFT JOIN currencies cu ON cu.id = pg.currency_id
       LEFT JOIN invoices i ON i.id = pg.invoice_id
       LEFT JOIN users u ON u.id = pg.created_by
       LEFT JOIN users uc ON uc.id = pg.confirmed_by
       LEFT JOIN users ux ON ux.id = pg.cancelled_by
       WHERE pg.id = $1 AND pg.company_id = $2`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  static async list(companyId, filters = {}) {
    const {
      direction,
      party_type,
      customer_id,
      supplier_id,
      status,
      date_from,
      date_to,
      search,
      page = 1,
      limit = 20,
    } = filters;

    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const safePage = Math.max(Number(page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = ['pg.company_id = $1'];

    if (direction) {
      if (!VALID_DIRECTIONS.includes(direction)) throw new ApiError(400, 'direction غير صالح');
      params.push(direction);
      conds.push(`pg.direction = $${params.length}`);
    }
    if (party_type) {
      if (!VALID_PARTY_TYPES.includes(party_type)) throw new ApiError(400, 'party_type غير صالح');
      params.push(party_type);
      conds.push(`pg.party_type = $${params.length}`);
    }
    if (customer_id) { params.push(customer_id); conds.push(`pg.customer_id = $${params.length}`); }
    if (supplier_id) { params.push(supplier_id); conds.push(`pg.supplier_id = $${params.length}`); }
    if (status) {
      if (!VALID_STATUSES.includes(status)) throw new ApiError(400, 'status غير صالح');
      params.push(status); conds.push(`pg.status = $${params.length}`);
    }
    if (date_from) { params.push(date_from); conds.push(`pg.group_date >= $${params.length}`); }
    if (date_to) { params.push(date_to); conds.push(`pg.group_date <= $${params.length}`); }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      const p = params.length;
      conds.push(`(pg.group_number ILIKE $${p} OR pg.notes ILIKE $${p})`);
    }

    const where = conds.join(' AND ');
    params.push(safeLimit, offset);
    const lm = params.length - 1;
    const off = params.length;

    const { rows } = await pool.query(
      `SELECT
         pg.id, pg.group_number, pg.group_date, pg.direction, pg.party_type,
         pg.total_amount, pg.exchange_rate, pg.status, pg.notes,
         pg.confirmed_at, pg.cancelled_at, pg.cancel_reason, pg.created_at,
         pg.customer_id, c.name AS customer_name,
         pg.supplier_id, s.name AS supplier_name,
         cu.code AS currency_code,
         (SELECT COUNT(*) FROM payment_group_lines pgl WHERE pgl.payment_group_id = pg.id) AS line_count
       FROM payment_groups pg
       LEFT JOIN customers c ON c.id = pg.customer_id
       LEFT JOIN suppliers s ON s.id = pg.supplier_id
       LEFT JOIN currencies cu ON cu.id = pg.currency_id
       WHERE ${where}
       ORDER BY pg.group_date DESC, pg.created_at DESC
       LIMIT $${lm} OFFSET $${off}`,
      params
    );

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM payment_groups pg WHERE ${where}`,
      params.slice(0, -2)
    );

    return {
      items: rows,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total: countRes.rows[0].total,
        pages: Math.ceil(countRes.rows[0].total / safeLimit),
      },
    };
  }

  static async getLines(client, companyId, groupId) {
    const executor = client || pool;
    const r = await executor.query(
      `SELECT
         pgl.*,
         cr.name AS cash_register_name,
         cr.code AS cash_register_code,
         ba.bank_name, ba.account_number AS bank_account_number,
         ch.cheque_number AS cheque_ref_number,
         ch.status AS cheque_status,
         p.voucher_number AS source_payment_voucher,
         gp.voucher_number AS generated_payment_voucher
       FROM payment_group_lines pgl
       LEFT JOIN cash_registers cr ON cr.id = pgl.cash_register_id
       LEFT JOIN bank_accounts ba ON ba.id = pgl.bank_account_id
       LEFT JOIN cheques ch ON ch.id = pgl.cheque_id
       LEFT JOIN payments p ON p.id = pgl.source_payment_id
       LEFT JOIN payments gp ON gp.id = pgl.generated_payment_id
       WHERE pgl.payment_group_id = $1 AND pgl.company_id = $2
       ORDER BY pgl.sort_order ASC, pgl.id ASC`,
      [groupId, companyId]
    );
    return r.rows;
  }

  static async getTargets(client, companyId, groupId) {
    const executor = client || pool;
    const r = await executor.query(
      `SELECT
         pgt.*,
         i.invoice_number,
         i.invoice_type,
         i.total AS invoice_total,
         i.paid_amount AS invoice_paid_amount,
         i.status AS invoice_status
       FROM payment_group_targets pgt
       LEFT JOIN invoices i ON i.id = pgt.invoice_id
       WHERE pgt.payment_group_id = $1 AND pgt.company_id = $2
       ORDER BY pgt.id ASC`,
      [groupId, companyId]
    );
    return r.rows;
  }
}

module.exports = PaymentGroup;
module.exports.VALID_DIRECTIONS = VALID_DIRECTIONS;
module.exports.VALID_PARTY_TYPES = VALID_PARTY_TYPES;
module.exports.VALID_STATUSES = VALID_STATUSES;
