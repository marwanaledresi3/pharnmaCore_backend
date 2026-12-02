// models/SalesQuotationItem.js
const { pool } = require('../config/pool');

class SalesQuotationItem {
  static async insertMany(companyId, quotationId, items = [], client = pool) {
    const inserted = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const { rows } = await client.query(
        `INSERT INTO sales_quotation_items (
           company_id, quotation_id, product_id, description,
           unit_id, conversion_factor, quantity, bonus_quantity,
           unit_price, discount_rate, discount_amount, net_unit_price,
           tax_rate, tax_amount, line_total, cost_center_id, sort_order
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         RETURNING *`,
        [
          companyId,
          quotationId,
          item.product_id,
          item.description || null,
          item.unit_id || null,
          item.conversion_factor ?? 1,
          item.quantity,
          item.bonus_quantity ?? 0,
          item.unit_price,
          item.discount_rate ?? 0,
          item.discount_amount ?? 0,
          item.net_unit_price ?? 0,
          item.tax_rate ?? 0,
          item.tax_amount ?? 0,
          item.line_total,
          item.cost_center_id || null,
          item.sort_order ?? i,
        ]
      );
      inserted.push(rows[0]);
    }
    return inserted;
  }

  static async deleteByQuotation(companyId, quotationId, client = pool) {
    await client.query(
      `DELETE FROM sales_quotation_items WHERE quotation_id = $1 AND company_id = $2`,
      [quotationId, companyId]
    );
  }

  static async findByQuotation(companyId, quotationId, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM sales_quotation_items
        WHERE quotation_id = $1 AND company_id = $2
        ORDER BY sort_order ASC, created_at ASC`,
      [quotationId, companyId]
    );
    return rows;
  }
}

module.exports = SalesQuotationItem;