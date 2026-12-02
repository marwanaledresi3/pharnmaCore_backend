// models/Rfq.js
const { pool } = require('../config/pool');

const VALID_STATUSES = ['draft', 'sent', 'evaluating', 'awarded', 'closed', 'cancelled'];

class Rfq {
  static VALID_STATUSES = VALID_STATUSES;

  static async list(companyId, filters = {}, client = pool) {
    const safeLimit = Math.min(Math.max(Number(filters.limit) || 20, 1), 100);
    const safePage = Math.max(Number(filters.page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = ['r.company_id = $1'];

    if (filters.status) {
      params.push(filters.status);
      conds.push(`r.status = $${params.length}`);
    }
    if (filters.purchase_request_id) {
      params.push(filters.purchase_request_id);
      conds.push(`r.purchase_request_id = $${params.length}`);
    }
    if (filters.project_id) {
      params.push(filters.project_id);
      conds.push(`r.project_id = $${params.length}`);
    }
    if (filters.branch_id) {
      params.push(filters.branch_id);
      conds.push(`r.branch_id = $${params.length}`);
    }
    if (filters.date_from) {
      params.push(filters.date_from);
      conds.push(`r.rfq_date >= $${params.length}`);
    }
    if (filters.date_to) {
      params.push(filters.date_to);
      conds.push(`r.rfq_date <= $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${filters.search}%`);
      conds.push(`(r.rfq_number ILIKE $${params.length} OR r.title ILIKE $${params.length})`);
    }

    const where = conds.join(' AND ');

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total FROM rfqs r WHERE ${where}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const listParams = [...params, safeLimit, offset];
    const { rows } = await client.query(
      `SELECT
         r.*,
         pr.request_number AS purchase_request_number,
         b.name  AS branch_name,
         w.name  AS warehouse_name,
         cc.name AS cost_center_name,
         p.project_number,
         p.name  AS project_name,
         cur.code   AS currency_code,
         cur.symbol AS currency_symbol,
         u.name AS created_by_name,
         (SELECT COUNT(*)::int FROM rfq_items ri WHERE ri.rfq_id = r.id) AS items_count,
         (SELECT COUNT(*)::int FROM rfq_quotes rq WHERE rq.rfq_id = r.id) AS quotes_count
       FROM rfqs r
       LEFT JOIN purchase_requests pr ON pr.id = r.purchase_request_id AND pr.company_id = r.company_id
       LEFT JOIN branches b       ON b.id  = r.branch_id      AND b.company_id  = r.company_id
       LEFT JOIN warehouses w     ON w.id  = r.warehouse_id   AND w.company_id  = r.company_id
       LEFT JOIN cost_centers cc  ON cc.id = r.cost_center_id AND cc.company_id = r.company_id
       LEFT JOIN projects p       ON p.id  = r.project_id     AND p.company_id  = r.company_id
       LEFT JOIN currencies cur   ON cur.id = r.currency_id
       LEFT JOIN users u          ON u.id  = r.created_by     AND u.company_id  = r.company_id
       WHERE ${where}
       ORDER BY r.rfq_date DESC, r.created_at DESC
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
         r.*,
         pr.request_number AS purchase_request_number,
         b.name  AS branch_name,
         w.name  AS warehouse_name,
         cc.name AS cost_center_name,
         p.project_number,
         p.name  AS project_name,
         cur.code   AS currency_code,
         cur.symbol AS currency_symbol,
         u.name AS created_by_name
       FROM rfqs r
       LEFT JOIN purchase_requests pr ON pr.id = r.purchase_request_id AND pr.company_id = r.company_id
       LEFT JOIN branches b       ON b.id  = r.branch_id      AND b.company_id  = r.company_id
       LEFT JOIN warehouses w     ON w.id  = r.warehouse_id   AND w.company_id  = r.company_id
       LEFT JOIN cost_centers cc  ON cc.id = r.cost_center_id AND cc.company_id = r.company_id
       LEFT JOIN projects p       ON p.id  = r.project_id     AND p.company_id  = r.company_id
       LEFT JOIN currencies cur   ON cur.id = r.currency_id
       LEFT JOIN users u          ON u.id  = r.created_by     AND u.company_id  = r.company_id
       WHERE r.id = $1 AND r.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const rfq = rows[0] || null;
    if (!rfq) return null;

    const [itemsRes, quotesRes] = await Promise.all([
      client.query(
        `SELECT
           ri.*,
           pri.requested_quantity AS pr_requested_quantity,
           prod.name AS product_name,
           prod.sku  AS product_sku,
           un.name   AS unit_name,
           un.symbol AS unit_symbol
         FROM rfq_items ri
         LEFT JOIN purchase_request_items pri ON pri.id = ri.pr_item_id AND pri.company_id = ri.company_id
         LEFT JOIN products prod ON prod.id = ri.product_id AND prod.company_id = ri.company_id
         LEFT JOIN units un      ON un.id = ri.unit_id     AND un.company_id  = ri.company_id
         WHERE ri.rfq_id = $1 AND ri.company_id = $2
         ORDER BY ri.sort_order ASC, ri.created_at ASC`,
        [id, companyId]
      ),
      client.query(
        `SELECT
           rq.*,
           s.name AS supplier_name,
           s.code AS supplier_code,
           cur.code AS quote_currency_code
         FROM rfq_quotes rq
         JOIN suppliers s ON s.id = rq.supplier_id AND s.company_id = rq.company_id
         LEFT JOIN currencies cur ON cur.id = rq.currency_id
         WHERE rq.rfq_id = $1 AND rq.company_id = $2
         ORDER BY rq.total ASC NULLS LAST, rq.created_at ASC`,
        [id, companyId]
      ),
    ]);

    return {
      ...rfq,
      items: itemsRes.rows,
      quotes: quotesRes.rows,
    };
  }

  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM rfqs WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async createHeader(companyId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO rfqs (
         company_id, rfq_number, rfq_date, submission_deadline,
         purchase_request_id, branch_id, warehouse_id, cost_center_id, project_id,
         currency_id, title, terms, notes, status, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        companyId,
        data.rfq_number,
        data.rfq_date,
        data.submission_deadline || null,
        data.purchase_request_id || null,
        data.branch_id || null,
        data.warehouse_id || null,
        data.cost_center_id || null,
        data.project_id || null,
        data.currency_id,
        data.title,
        data.terms || null,
        data.notes || null,
        data.status || 'draft',
        data.created_by || null,
      ]
    );
    return rows[0];
  }

  static async updateHeader(companyId, id, data = {}, client = pool) {
    const { rows } = await client.query(
      `UPDATE rfqs SET
         rfq_date             = COALESCE($1, rfq_date),
         submission_deadline  = COALESCE($2, submission_deadline),
         branch_id            = COALESCE($3, branch_id),
         warehouse_id         = COALESCE($4, warehouse_id),
         cost_center_id       = COALESCE($5, cost_center_id),
         project_id           = COALESCE($6, project_id),
         currency_id          = COALESCE($7, currency_id),
         title                = COALESCE($8, title),
         terms                = COALESCE($9, terms),
         notes                = COALESCE($10, notes),
         updated_at           = NOW()
       WHERE id = $11 AND company_id = $12
       RETURNING *`,
      [
        data.rfq_date || null,
        data.submission_deadline || null,
        data.branch_id || null,
        data.warehouse_id || null,
        data.cost_center_id || null,
        data.project_id || null,
        data.currency_id || null,
        data.title || null,
        data.terms || null,
        data.notes || null,
        id,
        companyId,
      ]
    );
    return rows[0] || null;
  }

  static async setStatus(companyId, id, status, extra = {}, client = pool) {
    const { rows } = await client.query(
      `UPDATE rfqs
          SET status = $1,
              awarded_quote_id = COALESCE($2, awarded_quote_id),
              closed_at = COALESCE($3, closed_at),
              updated_at = NOW()
        WHERE id = $4 AND company_id = $5
        RETURNING *`,
      [
        status,
        extra.awarded_quote_id || null,
        extra.closed_at || null,
        id,
        companyId,
      ]
    );
    return rows[0] || null;
  }

  static async cancelEditable(companyId, id, client = pool) {
    const { rows } = await client.query(
      `UPDATE rfqs
          SET status = 'cancelled', updated_at = NOW()
        WHERE id = $1 AND company_id = $2
          AND status IN ('draft', 'sent', 'evaluating')
        RETURNING *`,
      [id, companyId]
    );
    return rows[0] || null;
  }
}

module.exports = Rfq;