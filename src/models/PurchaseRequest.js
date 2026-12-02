// models/PurchaseRequest.js
const { pool } = require('../config/pool');

const VALID_PRIORITIES = ['low', 'normal', 'high', 'urgent'];
const VALID_STATUSES = [
  'draft',
  'pending_approval',
  'approved',
  'returned_for_edit',
  'rejected',
  'rfq_created',
  'partially_ordered',
  'ordered',
  'closed',
  'cancelled',
];

class PurchaseRequest {
  static VALID_PRIORITIES = VALID_PRIORITIES;
  static VALID_STATUSES = VALID_STATUSES;

  static async list(companyId, filters = {}, client = pool) {
    const safeLimit = Math.min(Math.max(Number(filters.limit) || 20, 1), 100);
    const safePage = Math.max(Number(filters.page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = ['pr.company_id = $1'];

    if (filters.status) {
      params.push(filters.status);
      conds.push(`pr.status = $${params.length}`);
    }
    if (filters.priority) {
      params.push(filters.priority);
      conds.push(`pr.priority = $${params.length}`);
    }
    if (filters.branch_id) {
      params.push(filters.branch_id);
      conds.push(`pr.branch_id = $${params.length}`);
    }
    if (filters.department_id) {
      params.push(filters.department_id);
      conds.push(`pr.department_id = $${params.length}`);
    }
    if (filters.project_id) {
      params.push(filters.project_id);
      conds.push(`pr.project_id = $${params.length}`);
    }
    if (filters.requested_by) {
      params.push(filters.requested_by);
      conds.push(`pr.requested_by = $${params.length}`);
    }
    if (filters.date_from) {
      params.push(filters.date_from);
      conds.push(`pr.request_date >= $${params.length}`);
    }
    if (filters.date_to) {
      params.push(filters.date_to);
      conds.push(`pr.request_date <= $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${filters.search}%`);
      conds.push(`(pr.request_number ILIKE $${params.length} OR pr.purpose ILIKE $${params.length})`);
    }

    const where = conds.join(' AND ');

    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total FROM purchase_requests pr WHERE ${where}`,
      params
    );
    const total = countRes.rows[0]?.total || 0;

    const listParams = [...params, safeLimit, offset];
    const { rows } = await client.query(
      `SELECT
         pr.*,
         b.name  AS branch_name,
         d.name  AS department_name,
         w.name  AS warehouse_name,
         cc.name AS cost_center_name,
         p.project_number,
         p.name  AS project_name,
         u.name AS requested_by_name,
         cur.code   AS currency_code,
         cur.symbol AS currency_symbol
       FROM purchase_requests pr
       LEFT JOIN branches b       ON b.id  = pr.branch_id       AND b.company_id  = pr.company_id
       LEFT JOIN departments d    ON d.id  = pr.department_id   AND d.company_id  = pr.company_id
       LEFT JOIN warehouses w     ON w.id  = pr.warehouse_id    AND w.company_id  = pr.company_id
       LEFT JOIN cost_centers cc  ON cc.id = pr.cost_center_id  AND cc.company_id = pr.company_id
       LEFT JOIN projects p       ON p.id  = pr.project_id      AND p.company_id  = pr.company_id
       LEFT JOIN users u          ON u.id  = pr.requested_by    AND u.company_id  = pr.company_id
       LEFT JOIN currencies cur   ON cur.id = pr.currency_id
       WHERE ${where}
       ORDER BY pr.request_date DESC, pr.created_at DESC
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
         pr.*,
         b.name  AS branch_name,
         d.name  AS department_name,
         w.name  AS warehouse_name,
         cc.name AS cost_center_name,
         p.project_number,
         p.name  AS project_name,
         u.name AS requested_by_name,
         cur.code   AS currency_code,
         cur.symbol AS currency_symbol
       FROM purchase_requests pr
       LEFT JOIN branches b       ON b.id  = pr.branch_id       AND b.company_id  = pr.company_id
       LEFT JOIN departments d    ON d.id  = pr.department_id   AND d.company_id  = pr.company_id
       LEFT JOIN warehouses w     ON w.id  = pr.warehouse_id    AND w.company_id  = pr.company_id
       LEFT JOIN cost_centers cc  ON cc.id = pr.cost_center_id  AND cc.company_id = pr.company_id
       LEFT JOIN projects p       ON p.id  = pr.project_id      AND p.company_id  = pr.company_id
       LEFT JOIN users u          ON u.id  = pr.requested_by    AND u.company_id  = pr.company_id
       LEFT JOIN currencies cur   ON cur.id = pr.currency_id
       WHERE pr.id = $1 AND pr.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const pr = rows[0] || null;
    if (!pr) return null;

    const itemsRes = await client.query(
      `SELECT
         pri.*,
         prod.name   AS product_name,
         prod.sku    AS product_sku,
         un.name     AS unit_name,
         un.symbol   AS unit_symbol,
         cc.name     AS cost_center_name
       FROM purchase_request_items pri
       LEFT JOIN products prod   ON prod.id = pri.product_id     AND prod.company_id = pri.company_id
       LEFT JOIN units un        ON un.id   = pri.unit_id        AND un.company_id  = pri.company_id
       LEFT JOIN cost_centers cc ON cc.id   = pri.cost_center_id AND cc.company_id  = pri.company_id
       WHERE pri.purchase_request_id = $1 AND pri.company_id = $2
       ORDER BY pri.sort_order ASC, pri.created_at ASC`,
      [id, companyId]
    );

    return { ...pr, items: itemsRes.rows };
  }

  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM purchase_requests
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async createHeader(companyId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO purchase_requests (
         company_id, request_number, request_date, required_date,
         branch_id, department_id, warehouse_id, cost_center_id, project_id,
         requested_by, priority, estimated_total, currency_id,
         purpose, notes, status
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       RETURNING *`,
      [
        companyId,
        data.request_number,
        data.request_date,
        data.required_date || null,
        data.branch_id || null,
        data.department_id || null,
        data.warehouse_id || null,
        data.cost_center_id || null,
        data.project_id || null,
        data.requested_by,
        data.priority || 'normal',
        data.estimated_total ?? 0,
        data.currency_id,
        data.purpose || null,
        data.notes || null,
        data.status || 'draft',
      ]
    );
    return rows[0];
  }

  static async updateHeader(companyId, id, data = {}, client = pool) {
    const { rows } = await client.query(
      `UPDATE purchase_requests SET
         request_date    = COALESCE($1, request_date),
         required_date   = COALESCE($2, required_date),
         branch_id       = COALESCE($3, branch_id),
         department_id   = COALESCE($4, department_id),
         warehouse_id    = COALESCE($5, warehouse_id),
         cost_center_id  = COALESCE($6, cost_center_id),
         project_id      = COALESCE($7, project_id),
         priority        = COALESCE($8, priority),
         currency_id     = COALESCE($9, currency_id),
         purpose         = COALESCE($10, purpose),
         notes           = COALESCE($11, notes),
         updated_at      = NOW()
       WHERE id = $12 AND company_id = $13
       RETURNING *`,
      [
        data.request_date || null,
        data.required_date || null,
        data.branch_id || null,
        data.department_id || null,
        data.warehouse_id || null,
        data.cost_center_id || null,
        data.project_id || null,
        data.priority || null,
        data.currency_id || null,
        data.purpose || null,
        data.notes || null,
        id,
        companyId,
      ]
    );
    return rows[0] || null;
  }

  static async deleteItems(companyId, prId, client = pool) {
    await client.query(
      `DELETE FROM purchase_request_items
        WHERE purchase_request_id = $1 AND company_id = $2`,
      [prId, companyId]
    );
  }

  static async recalcEstimatedTotal(companyId, prId, client = pool) {
    const { rows } = await client.query(
      `UPDATE purchase_requests pr
          SET estimated_total = COALESCE((
                SELECT SUM(pri.estimated_line_total)
                  FROM purchase_request_items pri
                 WHERE pri.purchase_request_id = pr.id
              ), 0),
              updated_at = NOW()
        WHERE pr.id = $1 AND pr.company_id = $2
        RETURNING estimated_total`,
      [prId, companyId]
    );
    return rows[0]?.estimated_total ?? 0;
  }

  static async setStatus(companyId, id, status, extra = {}, client = pool) {
    const { rows } = await client.query(
      `UPDATE purchase_requests
          SET status              = $1,
              approved_by         = COALESCE($2, approved_by),
              approved_at         = COALESCE($3, approved_at),
              rejected_reason     = COALESCE($4, rejected_reason),
              approval_request_id = COALESCE($5, approval_request_id),
              updated_at          = NOW()
        WHERE id = $6 AND company_id = $7
        RETURNING *`,
      [
        status,
        extra.approved_by || null,
        extra.approved_at || null,
        extra.rejected_reason || null,
        extra.approval_request_id || null,
        id,
        companyId,
      ]
    );
    return rows[0] || null;
  }

  static async cancelEditable(companyId, id, client = pool) {
    const { rows } = await client.query(
      `UPDATE purchase_requests
          SET status = 'cancelled', updated_at = NOW()
        WHERE id = $1
          AND company_id = $2
          AND status IN ('draft', 'returned_for_edit', 'rejected', 'pending_approval')
        RETURNING *`,
      [id, companyId]
    );
    return rows[0] || null;
  }
}

module.exports = PurchaseRequest;