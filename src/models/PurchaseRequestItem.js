// models/PurchaseRequestItem.js
const { pool } = require('../config/pool');

class PurchaseRequestItem {
  static async listByPr(companyId, prId, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM purchase_request_items
        WHERE purchase_request_id = $1 AND company_id = $2
        ORDER BY sort_order ASC, created_at ASC`,
      [prId, companyId]
    );
    return rows;
  }

  static async insertMany(companyId, prId, items = [], client = pool) {
    const inserted = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const { rows } = await client.query(
        `INSERT INTO purchase_request_items (
           company_id, purchase_request_id, product_id, description,
           unit_id, conversion_factor, requested_quantity,
           estimated_unit_price, cost_center_id, notes, sort_order
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING *`,
        [
          companyId,
          prId,
          item.product_id || null,
          item.description,
          item.unit_id || null,
          item.conversion_factor ?? 1,
          item.requested_quantity,
          item.estimated_unit_price ?? 0,
          item.cost_center_id || null,
          item.notes || null,
          item.sort_order ?? i,
        ]
      );
      inserted.push(rows[0]);
    }
    return inserted;
  }

  static async deleteByPr(companyId, prId, client = pool) {
    await client.query(
      `DELETE FROM purchase_request_items
        WHERE purchase_request_id = $1 AND company_id = $2`,
      [prId, companyId]
    );
  }
}

module.exports = PurchaseRequestItem;