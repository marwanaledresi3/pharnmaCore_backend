// models/PosTransaction.js
const { pool } = require('../config/pool');

const VALID_TX_TYPES = ['sale', 'return', 'void'];
const VALID_TX_STATUSES = ['pending', 'completed', 'voided', 'refunded'];
const VALID_PAYMENT_METHODS = ['cash', 'card', 'wallet', 'mixed', 'credit'];

class PosTransaction {
  static async list(companyId, filters = {}, client = pool) {
    const conditions = ['pt.company_id = $1'];
    const params = [companyId];

    if (filters.pos_session_id) {
      params.push(filters.pos_session_id);
      conditions.push(`pt.pos_session_id = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status);
      conditions.push(`pt.status = $${params.length}`);
    }
    if (filters.payment_method) {
      params.push(filters.payment_method);
      conditions.push(`pt.payment_method = $${params.length}`);
    }
    if (filters.date_from) {
      params.push(filters.date_from);
      conditions.push(`pt.created_at::date >= $${params.length}`);
    }
    if (filters.date_to) {
      params.push(filters.date_to);
      conditions.push(`pt.created_at::date <= $${params.length}`);
    }
    if (filters.search) {
      params.push(`%${String(filters.search).trim()}%`);
      const p = params.length;
      conditions.push(
        `(pt.transaction_number ILIKE $${p} OR pt.customer_name ILIKE $${p})`
      );
    }

    const limit = filters.limit ? Math.min(Number(filters.limit), 100) : null;
    const offset = filters.page && limit ? (Number(filters.page) - 1) * limit : 0;

    let paginationSql = '';
    if (limit) {
      params.push(limit);
      paginationSql += ` LIMIT $${params.length}`;
      if (offset > 0) {
        params.push(offset);
        paginationSql += ` OFFSET $${params.length}`;
      }
    }

    const { rows } = await client.query(
      `SELECT
         pt.*,
         c.name AS customer_name_full,
         u_cashier.name AS cashier_name
       FROM pos_transactions pt
       LEFT JOIN customers c ON c.id = pt.customer_id
       LEFT JOIN users u_cashier ON u_cashier.id = pt.cashier_user_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY pt.created_at DESC${paginationSql}`,
      params
    );

    return rows;
  }

  static async findById(companyId, id, client = pool) {
    const { rows: txRows } = await client.query(
      `SELECT
         pt.*,
         c.name AS customer_name_full,
         u_cashier.name AS cashier_name
       FROM pos_transactions pt
       LEFT JOIN customers c ON c.id = pt.customer_id
       LEFT JOIN users u_cashier ON u_cashier.id = pt.cashier_user_id
       WHERE pt.id = $1 AND pt.company_id = $2
       LIMIT 1`,
      [id, companyId]
    );

    const tx = txRows[0] || null;
    if (!tx) return null;

    const { rows: items } = await client.query(
      `SELECT
         pti.*,
         p.name AS product_name_full,
         p.sku AS product_sku,
         u.name AS unit_name
       FROM pos_transaction_items pti
       LEFT JOIN products p ON p.id = pti.product_id
       LEFT JOIN units u ON u.id = pti.unit_id
       WHERE pti.pos_transaction_id = $1
       ORDER BY pti.sort_order ASC, pti.id ASC`,
      [id]
    );

    tx.items = items;
    return tx;
  }

  static async create(companyId, payload, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO pos_transactions (
         company_id, pos_session_id, transaction_number, transaction_type,
         customer_id, customer_name, customer_phone,
         subtotal, discount_rate, discount_amount, tax_total, total,
         paid_amount, change_amount, payment_method, payment_reference,
         status, cashier_user_id, notes
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19
       )
       RETURNING *`,
      [
        companyId,
        payload.pos_session_id,
        payload.transaction_number,
        payload.transaction_type || 'sale',
        payload.customer_id || null,
        payload.customer_name || null,
        payload.customer_phone || null,
        payload.subtotal || 0,
        payload.discount_rate || 0,
        payload.discount_amount || 0,
        payload.tax_total || 0,
        payload.total || 0,
        payload.paid_amount || 0,
        payload.change_amount || 0,
        payload.payment_method,
        payload.payment_reference || null,
        payload.status || 'completed',
        payload.cashier_user_id,
        payload.notes || null,
      ]
    );
    return rows[0];
  }

  static async addItem(companyId, transactionId, payload, client = pool) {
    const { rows } = await client.query(
      `INSERT INTO pos_transaction_items (
         company_id, pos_transaction_id, product_id, product_name, sku, barcode,
         unit_id, quantity, unit_price, discount_rate, discount_amount,
         tax_rate, tax_amount, line_total, batch_id, is_return, original_item_id, sort_order
       )
       VALUES (
         $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
       )
       RETURNING *`,
      [
        companyId,
        transactionId,
        payload.product_id,
        payload.product_name,
        payload.sku || null,
        payload.barcode || null,
        payload.unit_id || null,
        payload.quantity,
        payload.unit_price,
        payload.discount_rate || 0,
        payload.discount_amount || 0,
        payload.tax_rate || 0,
        payload.tax_amount || 0,
        payload.line_total,
        payload.batch_id || null,
        payload.is_return || false,
        payload.original_item_id || null,
        payload.sort_order || 0,
      ]
    );
    return rows[0];
  }

  static async void(companyId, id, userId, client = pool) {
    const { rows } = await client.query(
      `UPDATE pos_transactions
       SET status = 'voided',
           notes = COALESCE(notes || E'\\n', '') || 'ألغيت بواسطة المستخدم ' || $3,
           updated_at = NOW()
       WHERE id = $1 AND company_id = $2 AND status = 'completed'
       RETURNING *`,
      [id, companyId, userId]
    );
    return rows[0] || null;
  }
}

module.exports = PosTransaction;
module.exports.VALID_TX_TYPES = VALID_TX_TYPES;
module.exports.VALID_TX_STATUSES = VALID_TX_STATUSES;
module.exports.VALID_PAYMENT_METHODS = VALID_PAYMENT_METHODS;