const { pool } = require('../config/pool');

class Batch {
  static async list(companyId, {
    product_id,
    warehouse_id,
    expiring_soon,
    page = 1,
    limit = 20,
  } = {}) {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const safePage = Math.max(Number(page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = ['b.company_id = $1'];

    if (product_id) {
      params.push(product_id);
      conds.push(`b.product_id = $${params.length}`);
    }
    if (warehouse_id) {
      params.push(warehouse_id);
      conds.push(`b.warehouse_id = $${params.length}`);
    }
    if (expiring_soon === true || expiring_soon === 'true') {
      conds.push(`b.expiry_date IS NOT NULL`);
      conds.push(`b.expiry_date <= CURRENT_DATE + INTERVAL '30 days'`);
      conds.push(`b.quantity > 0`);
    }

    params.push(safeLimit, offset);

    const rows = await pool.query(
      `SELECT b.id, b.product_id, p.name AS product_name, p.sku,
              p.item_type, p.track_expiry,
              b.warehouse_id, w.name AS warehouse_name, w.warehouse_type,
              b.batch_number, b.expiry_date, b.cost_price, b.quantity, b.created_at
       FROM product_batches b
       JOIN products p ON p.id = b.product_id AND p.company_id = b.company_id
       JOIN warehouses w ON w.id = b.warehouse_id AND w.company_id = b.company_id
       WHERE ${conds.join(' AND ')}
       ORDER BY b.expiry_date ASC NULLS LAST, b.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );

    return rows.rows;
  }

  static async create(client, companyId, data) {
    const executor = client || pool;
    const expiryDate = data.expiry_date || null;

    const r = await executor.query(
      `INSERT INTO product_batches
         (company_id, product_id, warehouse_id, batch_number, expiry_date, cost_price, quantity)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, product_id, warehouse_id, batch_number, quantity, expiry_date, cost_price, created_at`,
      [
        companyId,
        data.product_id,
        data.warehouse_id,
        data.batch_number,
        expiryDate,
        Number(data.cost_price) || 0,
        Number(data.quantity),
      ]
    );
    return r.rows[0];
  }
}

module.exports = Batch;