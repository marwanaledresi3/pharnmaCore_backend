// models/RfqItem.js
const { pool } = require('../config/pool');

class RfqItem {
  static async insertMany(companyId, rfqId, items = [], client = pool) {
    const inserted = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const { rows } = await client.query(
        `INSERT INTO rfq_items (
           company_id, rfq_id, pr_item_id, product_id, description,
           unit_id, conversion_factor, quantity, sort_order, notes
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING *`,
        [
          companyId,
          rfqId,
          item.pr_item_id || null,
          item.product_id || null,
          item.description,
          item.unit_id || null,
          item.conversion_factor ?? 1,
          item.quantity,
          item.sort_order ?? i,
          item.notes || null,
        ]
      );
      inserted.push(rows[0]);
    }
    return inserted;
  }

  static async deleteByRfq(companyId, rfqId, client = pool) {
    await client.query(
      `DELETE FROM rfq_items WHERE rfq_id = $1 AND company_id = $2`,
      [rfqId, companyId]
    );
  }

  static async findByRfq(companyId, rfqId, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM rfq_items WHERE rfq_id = $1 AND company_id = $2
        ORDER BY sort_order ASC, created_at ASC`,
      [rfqId, companyId]
    );
    return rows;
  }
}

module.exports = RfqItem;