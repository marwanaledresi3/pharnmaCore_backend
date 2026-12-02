// models/RfqQuoteItem.js
const { pool } = require('../config/pool');

class RfqQuoteItem {
  static async insertMany(companyId, quoteId, items = [], client = pool) {
    const inserted = [];
    for (const item of items) {
      const { rows } = await client.query(
        `INSERT INTO rfq_quote_items (
           company_id, rfq_quote_id, rfq_item_id, product_id, quantity,
           unit_price, discount_rate, discount_amount,
           tax_rate, tax_amount, line_total, notes
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING *`,
        [
          companyId,
          quoteId,
          item.rfq_item_id,
          item.product_id || null,
          item.quantity,
          item.unit_price,
          item.discount_rate ?? 0,
          item.discount_amount ?? 0,
          item.tax_rate ?? 0,
          item.tax_amount ?? 0,
          item.line_total,
          item.notes || null,
        ]
      );
      inserted.push(rows[0]);
    }
    return inserted;
  }

  static async deleteByQuote(companyId, quoteId, client = pool) {
    await client.query(
      `DELETE FROM rfq_quote_items WHERE rfq_quote_id = $1 AND company_id = $2`,
      [quoteId, companyId]
    );
  }
}

module.exports = RfqQuoteItem;