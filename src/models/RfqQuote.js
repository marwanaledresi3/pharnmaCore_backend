// models/RfqQuote.js
const { pool } = require('../config/pool');

const VALID_QUOTE_STATUSES = ['invited', 'received', 'shortlisted', 'awarded', 'rejected', 'declined'];

class RfqQuote {
  static VALID_QUOTE_STATUSES = VALID_QUOTE_STATUSES;

  static async listByRfq(companyId, rfqId, client = pool) {
    const { rows } = await client.query(
      `SELECT
         rq.*,
         s.name AS supplier_name,
         s.code AS supplier_code,
         cur.code AS currency_code
       FROM rfq_quotes rq
       JOIN suppliers s ON s.id = rq.supplier_id AND s.company_id = rq.company_id
       LEFT JOIN currencies cur ON cur.id = rq.currency_id
       WHERE rq.rfq_id = $1 AND rq.company_id = $2
       ORDER BY rq.total ASC NULLS LAST, rq.created_at ASC`,
      [rfqId, companyId]
    );
    return rows;
  }

  static async findById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT
         rq.*,
         s.name AS supplier_name,
         s.code AS supplier_code,
         s.connected_company_id,
         cur.code AS currency_code
       FROM rfq_quotes rq
       JOIN suppliers s ON s.id = rq.supplier_id AND s.company_id = rq.company_id
       LEFT JOIN currencies cur ON cur.id = rq.currency_id
       WHERE rq.id = $1 AND rq.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );
    const quote = rows[0] || null;
    if (!quote) return null;

    const itemsRes = await client.query(
      `SELECT
         rqi.*,
         ri.description AS rfq_item_description,
         ri.quantity    AS rfq_item_quantity,
         ri.unit_id     AS rfq_item_unit_id,
         prod.name      AS product_name,
         prod.sku       AS product_sku
       FROM rfq_quote_items rqi
       JOIN rfq_items ri ON ri.id = rqi.rfq_item_id AND ri.company_id = rqi.company_id
       LEFT JOIN products prod ON prod.id = rqi.product_id AND prod.company_id = rqi.company_id
       WHERE rqi.rfq_quote_id = $1 AND rqi.company_id = $2
       ORDER BY ri.sort_order ASC`,
      [id, companyId]
    );

    return { ...quote, items: itemsRes.rows };
  }

  static async lockById(companyId, id, client = pool) {
    const { rows } = await client.query(
      `SELECT * FROM rfq_quotes WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async createHeader(companyId, data = {}, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO rfq_quotes (
         company_id, rfq_id, supplier_id, supplier_quote_ref,
         quote_date, valid_until, currency_id, exchange_rate,
         delivery_lead_days, payment_terms_days,
         subtotal, discount_rate, discount_amount, tax_total, total,
         status, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING *`,
      [
        companyId,
        data.rfq_id,
        data.supplier_id,
        data.supplier_quote_ref || null,
        data.quote_date,
        data.valid_until || null,
        data.currency_id,
        data.exchange_rate ?? 1,
        data.delivery_lead_days ?? 0,
        data.payment_terms_days ?? 30,
        data.subtotal ?? 0,
        data.discount_rate ?? 0,
        data.discount_amount ?? 0,
        data.tax_total ?? 0,
        data.total ?? 0,
        data.status || 'invited',
        data.notes || null,
        data.created_by || null,
      ]
    );
    return rows[0];
  }

  static async updateTotals(companyId, id, totals = {}, client = pool) {
    const { rows } = await client.query(
      `UPDATE rfq_quotes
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
      `UPDATE rfq_quotes
          SET status = $1,
              is_winner = COALESCE($2, is_winner),
              updated_at = NOW()
        WHERE id = $3 AND company_id = $4
        RETURNING *`,
      [status, extra.is_winner ?? null, id, companyId]
    );
    return rows[0] || null;
  }

  /**
   * ترسية عرض واحد ورفض البقية
   */
  static async markWinnerAndRejectOthers(companyId, rfqId, quoteId, client = pool) {
    await client.query(
      `UPDATE rfq_quotes
          SET is_winner = (id = $1),
              status    = CASE WHEN id = $1 THEN 'awarded' ELSE 'rejected' END,
              updated_at = NOW()
        WHERE rfq_id = $2 AND company_id = $3
          AND status NOT IN ('declined')`,
      [quoteId, rfqId, companyId]
    );
  }

  static async deleteByRfq(companyId, rfqId, client = pool) {
    await client.query(
      `DELETE FROM rfq_quotes WHERE rfq_id = $1 AND company_id = $2`,
      [rfqId, companyId]
    );
  }
}

module.exports = RfqQuote;