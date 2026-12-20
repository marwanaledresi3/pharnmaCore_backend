// models/OpeningBalance.js
const { pool } = require('../config/pool');

class OpeningBalance {
  static async list(companyId, filters = {}, client = pool) {
    const safeLimit = Math.min(Math.max(Number(filters.limit) || 20, 1), 100);
    const safePage = Math.max(Number(filters.page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = [`je.company_id = $1`, `je.source_type = 'opening_balance'`];

    if (filters.status) {
      params.push(filters.status);
      conds.push(`je.status = $${params.length}`);
    }
    if (filters.date_from) {
      params.push(filters.date_from);
      conds.push(`je.entry_date >= $${params.length}`);
    }
    if (filters.date_to) {
      params.push(filters.date_to);
      conds.push(`je.entry_date <= $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${filters.search}%`);
      conds.push(`(je.entry_number_display ILIKE $${params.length} OR je.description ILIKE $${params.length})`);
    }

    const where = conds.join(' AND ');

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total FROM journal_entries je WHERE ${where}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const listParams = [...params, safeLimit, offset];
    const { rows } = await client.query(
      `SELECT
         je.*,
         u.name AS created_by_name,
         COALESCE((SELECT SUM(jel.debit)  FROM journal_entry_lines jel WHERE jel.journal_entry_id = je.id), 0) AS total_debit,
         COALESCE((SELECT SUM(jel.credit) FROM journal_entry_lines jel WHERE jel.journal_entry_id = je.id), 0) AS total_credit,
         (SELECT COUNT(*)::int FROM journal_entry_lines jel WHERE jel.journal_entry_id = je.id) AS lines_count
       FROM journal_entries je
       LEFT JOIN users u ON u.id = je.created_by AND u.company_id = je.company_id
       WHERE ${where}
       ORDER BY je.entry_date DESC, je.created_at DESC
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

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         je.*,
         u.name AS created_by_name
       FROM journal_entries je
       LEFT JOIN users u ON u.id = je.created_by AND u.company_id = je.company_id
       WHERE je.id = $1
         AND je.company_id = $2
         AND je.source_type = 'opening_balance'
       LIMIT 1`,
      [id, companyId]
    );

    const entry = rows[0] || null;
    if (!entry) return null;

    const [linesRes, cashRes, bankRes, invRes, stockRes] = await Promise.all([
      client.query(
        `SELECT
           jel.*,
           coa.code AS account_code,
           coa.name AS account_name,
           coa.account_type,
           cc.code  AS cost_center_code,
           cc.name  AS cost_center_name
         FROM journal_entry_lines jel
         JOIN chart_of_accounts coa ON coa.id = jel.account_id AND coa.company_id = $2
         LEFT JOIN cost_centers cc  ON cc.id  = jel.cost_center_id AND cc.company_id = $2
         WHERE jel.journal_entry_id = $1
         ORDER BY jel.debit DESC, coa.code ASC`,
        [id, companyId]
      ),
      client.query(
        `SELECT cr.id, cr.code, cr.name, cr.opening_balance, cr.opening_balance_date, cur.code AS currency_code
         FROM cash_registers cr
         LEFT JOIN currencies cur ON cur.id = cr.currency_id
         WHERE cr.opening_journal_entry_id = $1 AND cr.company_id = $2`,
        [id, companyId]
      ),
      client.query(
        `SELECT ba.id, ba.code, ba.bank_name, ba.account_name, ba.account_number, ba.opening_balance, ba.opening_balance_date, cur.code AS currency_code
         FROM bank_accounts ba
         LEFT JOIN currencies cur ON cur.id = ba.currency_id
         WHERE ba.opening_journal_entry_id = $1 AND ba.company_id = $2`,
        [id, companyId]
      ),
      client.query(
        `SELECT
           i.id, i.invoice_number, i.invoice_type, i.invoice_date, i.due_date,
           i.total, i.paid_amount, i.status, i.exchange_rate,
           cur.code AS currency_code,
           c.name   AS customer_name,
           s.name   AS supplier_name
         FROM invoices i
         LEFT JOIN currencies cur ON cur.id = i.currency_id
         LEFT JOIN customers c    ON c.id   = i.customer_id AND c.company_id = i.company_id
         LEFT JOIN suppliers s    ON s.id   = i.supplier_id AND s.company_id = i.company_id
         WHERE i.journal_entry_id = $1
           AND i.company_id = $2
           AND i.reference_type = 'opening_balance'`,
        [id, companyId]
      ),
      client.query(
        `SELECT
           sm.id AS movement_id, sm.warehouse_id, w.name AS warehouse_name,
           pb.id AS batch_id, pb.product_id, p.sku, p.name AS product_name,
           pb.batch_number, pb.expiry_date, sm.quantity, sm.unit_cost
         FROM stock_movements sm
         JOIN product_batches pb ON pb.id = sm.batch_id AND pb.company_id = sm.company_id
         JOIN products p         ON p.id  = pb.product_id AND p.company_id = sm.company_id
         JOIN warehouses w       ON w.id  = sm.warehouse_id AND w.company_id = sm.company_id
         WHERE sm.reference_type = 'opening_balance'
           AND sm.reference_id = $1
           AND sm.company_id = $2`,
        [id, companyId]
      ),
    ]);

    return {
      ...entry,
      lines: linesRes.rows,
      cash_registers: cashRes.rows,
      bank_accounts: bankRes.rows,
      party_invoices: invRes.rows,
      inventory_batches: stockRes.rows,
    };
  }
}

module.exports = OpeningBalance;