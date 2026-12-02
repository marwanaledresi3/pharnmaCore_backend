// models/SalesQuotation.js
const { pool } = require('../config/pool');

const VALID_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'returned_for_edit',
  'sent',
  'accepted',
  'converted',
  'rejected',
  'expired',
  'cancelled',
];

class SalesQuotation {
  static VALID_STATUSES = VALID_STATUSES;

  static async list(companyId, filters = {}, client = pool) {
    const safeLimit = Math.min(Math.max(Number(filters.limit) || 20, 1), 100);
    const safePage = Math.max(Number(filters.page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = ['sq.company_id = $1'];

    if (filters.status) {
      params.push(filters.status);
      conds.push(`sq.status = $${params.length}`);
    }
    if (filters.customer_id) {
      params.push(filters.customer_id);
      conds.push(`sq.customer_id = $${params.length}`);
    }
    if (filters.branch_id) {
      params.push(filters.branch_id);
      conds.push(`sq.branch_id = $${params.length}`);
    }
    if (filters.project_id) {
      params.push(filters.project_id);
      conds.push(`sq.project_id = $${params.length}`);
    }
    if (filters.salesperson_employee_id) {
      params.push(filters.salesperson_employee_id);
      conds.push(`sq.salesperson_employee_id = $${params.length}`);
    }
    if (filters.date_from) {
      params.push(filters.date_from);
      conds.push(`sq.quotation_date >= $${params.length}`);
    }
    if (filters.date_to) {
      params.push(filters.date_to);
      conds.push(`sq.quotation_date <= $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${filters.search}%`);
      conds.push(`(sq.quotation_number ILIKE $${params.length}
                   OR sq.prospect_name ILIKE $${params.length}
                   OR sq.notes ILIKE $${params.length})`);
    }

    const where = conds.join(' AND ');

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total FROM sales_quotations sq WHERE ${where}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const listParams = [...params, safeLimit, offset];
    const { rows } = await client.query(
      `SELECT
         sq.*,
         c.name AS customer_name,
         c.code AS customer_code,
         b.name AS branch_name,
         w.name AS warehouse_name,
         cc.name AS cost_center_name,
         p.project_number,
         p.name  AS project_name,
         e.full_name AS salesperson_name,
         cur.code   AS currency_code,
         cur.symbol AS currency_symbol,
         u.name AS created_by_name
       FROM sales_quotations sq
       LEFT JOIN customers c      ON c.id  = sq.customer_id              AND c.company_id = sq.company_id
       LEFT JOIN branches b       ON b.id  = sq.branch_id                AND b.company_id = sq.company_id
       LEFT JOIN warehouses w     ON w.id  = sq.warehouse_id             AND w.company_id = sq.company_id
       LEFT JOIN cost_centers cc  ON cc.id = sq.cost_center_id           AND cc.company_id = sq.company_id
       LEFT JOIN projects p       ON p.id  = sq.project_id               AND p.company_id = sq.company_id
       LEFT JOIN employees e      ON e.id  = sq.salesperson_employee_id  AND e.company_id = sq.company_id
       LEFT JOIN currencies cur   ON cur.id = sq.currency_id
       LEFT JOIN users u          ON u.id  = sq.created_by               AND u.company_id = sq.company_id
       WHERE ${where}
       ORDER BY sq.quotation_date DESC, sq.created_at DESC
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
         sq.*,
         c.name AS customer_name,
         c.code AS customer_code,
         b.name AS branch_name,
         w.name AS warehouse_name,
         cc.name AS cost_center_name,
         p.project_number,
         p.name  AS project_name,
         e.full_name AS salesperson_name,
         cur.code   AS currency_code,
         cur.symbol AS currency_symbol,
         u.name AS created_by_name,
         parent.quotation_number AS parent_quotation_number
       FROM sales_quotations sq
       LEFT JOIN customers c       ON c.id  = sq.customer_id              AND c.company_id = sq.company_id
       LEFT JOIN branches b        ON b.id  = sq.branch_id                AND b.company_id = sq.company_id
       LEFT JOIN warehouses w      ON w.id  = sq.warehouse_id             AND w.company_id = sq.company_id
       LEFT JOIN cost_centers cc   ON cc.id = sq.cost_center_id           AND cc.company_id = sq.company_id
       LEFT JOIN projects p        ON p.id  = sq.project_id               AND p.company_id = sq.company_id
       LEFT JOIN employees e       ON e.id  = sq.salesperson_employee_id  AND e.company_id = sq.company_id
       LEFT JOIN currencies cur    ON cur.id = sq.currency_id
       LEFT JOIN users u           ON u.id  = sq.created_by               AND u.company_id = sq.company_id
       LEFT JOIN sales_quotations parent ON parent.id = sq.parent_quotation_id AND parent.company_id = sq.company_id
       WHERE sq.id = $1 AND sq.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const sq = rows[0] || null;
    if (!sq) return null;

    const itemsRes = await client.query(
      `SELECT
         sqi.*,
         prod.name   AS product_name,
         prod.sku    AS product_sku,
         un.name     AS unit_name,
         un.symbol   AS unit_symbol,
         cc.name     AS cost_center_name
       FROM sales_quotation_items sqi
       LEFT JOIN products prod    ON prod.id = sqi.product_id    AND prod.company_id = sqi.company_id
       LEFT JOIN units un         ON un.id   = sqi.unit_id       AND un.company_id  = sqi.company_id
       LEFT JOIN cost_centers cc  ON cc.id   = sqi.cost_center_id AND cc.company_id = sqi.company_id
       WHERE sqi.quotation_id = $1 AND sqi.company_id = $2
       ORDER BY sqi.sort_order ASC, sqi.created_at ASC`,
      [id, companyId]
    );

    return { ...sq, items: itemsRes.rows };
  }

  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM sales_quotations WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async createHeader(companyId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO sales_quotations (
         company_id, quotation_number, revision_no, parent_quotation_id,
         quotation_date, valid_until, customer_id,
         prospect_name, prospect_phone, prospect_email,
         warehouse_id, branch_id, cost_center_id, project_id, salesperson_employee_id,
         currency_id, exchange_rate,
         subtotal, discount_rate, discount_amount, tax_total, total,
         payment_terms_days, terms_and_conditions, notes,
         status, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27)
       RETURNING *`,
      [
        companyId,
        data.quotation_number,
        data.revision_no ?? 1,
        data.parent_quotation_id || null,
        data.quotation_date,
        data.valid_until,
        data.customer_id || null,
        data.prospect_name || null,
        data.prospect_phone || null,
        data.prospect_email || null,
        data.warehouse_id || null,
        data.branch_id || null,
        data.cost_center_id || null,
        data.project_id || null,
        data.salesperson_employee_id || null,
        data.currency_id,
        data.exchange_rate ?? 1,
        data.subtotal ?? 0,
        data.discount_rate ?? 0,
        data.discount_amount ?? 0,
        data.tax_total ?? 0,
        data.total ?? 0,
        data.payment_terms_days ?? 0,
        data.terms_and_conditions || null,
        data.notes || null,
        data.status || 'draft',
        data.created_by || null,
      ]
    );
    return rows[0];
  }

  static async updateHeader(companyId, id, data = {}, client = pool) {
    const { rows } = await client.query(
      `UPDATE sales_quotations SET
         quotation_date           = COALESCE($1, quotation_date),
         valid_until              = COALESCE($2, valid_until),
         customer_id              = COALESCE($3, customer_id),
         prospect_name            = COALESCE($4, prospect_name),
         prospect_phone           = COALESCE($5, prospect_phone),
         prospect_email           = COALESCE($6, prospect_email),
         warehouse_id             = COALESCE($7, warehouse_id),
         branch_id                = COALESCE($8, branch_id),
         cost_center_id           = COALESCE($9, cost_center_id),
         project_id               = COALESCE($10, project_id),
         salesperson_employee_id  = COALESCE($11, salesperson_employee_id),
         currency_id              = COALESCE($12, currency_id),
         exchange_rate            = COALESCE($13, exchange_rate),
         payment_terms_days       = COALESCE($14, payment_terms_days),
         terms_and_conditions     = COALESCE($15, terms_and_conditions),
         notes                    = COALESCE($16, notes),
         updated_at               = NOW()
       WHERE id = $17 AND company_id = $18
       RETURNING *`,
      [
        data.quotation_date || null,
        data.valid_until || null,
        data.customer_id || null,
        data.prospect_name || null,
        data.prospect_phone || null,
        data.prospect_email || null,
        data.warehouse_id || null,
        data.branch_id || null,
        data.cost_center_id || null,
        data.project_id || null,
        data.salesperson_employee_id || null,
        data.currency_id || null,
        data.exchange_rate ?? null,
        data.payment_terms_days ?? null,
        data.terms_and_conditions || null,
        data.notes || null,
        id,
        companyId,
      ]
    );
    return rows[0] || null;
  }

  static async updateTotals(companyId, id, totals = {}, client = pool) {
    const { rows } = await client.query(
      `UPDATE sales_quotations
          SET subtotal        = $1,
              discount_rate   = $2,
              discount_amount = $3,
              tax_total       = $4,
              total           = $5,
              updated_at      = NOW()
        WHERE id = $6 AND company_id = $7
        RETURNING *`,
      [
        totals.subtotal ?? 0,
        totals.discount_rate ?? 0,
        totals.discount_amount ?? 0,
        totals.tax_total ?? 0,
        totals.total ?? 0,
        id,
        companyId,
      ]
    );
    return rows[0] || null;
  }

  static async setStatus(companyId, id, status, extra = {}, client = pool) {
    const { rows } = await client.query(
      `UPDATE sales_quotations
          SET status                   = $1,
              approval_request_id      = COALESCE($2, approval_request_id),
              converted_sales_order_id = COALESCE($3, converted_sales_order_id),
              sent_at                  = COALESCE($4, sent_at),
              accepted_at              = COALESCE($5, accepted_at),
              rejected_reason          = COALESCE($6, rejected_reason),
              updated_at               = NOW()
        WHERE id = $7 AND company_id = $8
        RETURNING *`,
      [
        status,
        extra.approval_request_id || null,
        extra.converted_sales_order_id || null,
        extra.sent_at || null,
        extra.accepted_at || null,
        extra.rejected_reason || null,
        id,
        companyId,
      ]
    );
    return rows[0] || null;
  }

  static async cancelEditable(companyId, id, client = pool) {
    const { rows } = await client.query(
      `UPDATE sales_quotations
          SET status = 'cancelled', updated_at = NOW()
        WHERE id = $1 AND company_id = $2
          AND status IN ('draft', 'returned_for_edit', 'rejected', 'pending_approval', 'approved', 'sent')
        RETURNING *`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async markExpired(companyId, id, client = pool) {
    const { rows } = await client.query(
      `UPDATE sales_quotations
          SET status = 'expired', updated_at = NOW()
        WHERE id = $1 AND company_id = $2
          AND status IN ('draft', 'approved', 'sent', 'accepted')
          AND valid_until < CURRENT_DATE
        RETURNING *`,
      [id, companyId]
    );
    return rows[0] || null;
  }
}

module.exports = SalesQuotation;