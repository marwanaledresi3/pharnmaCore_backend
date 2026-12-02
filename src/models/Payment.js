// models/Payment.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const VALID_PAYMENT_TYPES = ['receive', 'pay', 'refund', 'credit_apply'];
const VALID_METHODS = ['cash', 'bank', 'cheque', 'card', 'wallet', 'credit_balance'];
const VALID_STATUSES = ['draft', 'pending_approval', 'approved', 'confirmed', 'rejected', 'cancelled'];

class Payment {
  static async create(client, companyId, data) {
    const {
      invoice_id,
      supplier_id,
      customer_id,
      cash_register_id,
      bank_account_id,
      cash_register_shift_id,
      bank_transaction_id,
      counter_account_id,
      party_name,
      payment_type,
      amount,
      currency_id,
      exchange_rate = 1,
      payment_date,
      method,
      reference,
      voucher_number,
      external_reference,
      description,
      notes,
      status = 'draft',
      journal_entry_id,
      idempotency_key,
      created_by,
      confirmed_by,
      confirmed_at,
      refund_of_payment_id,
    } = data;

    if (!VALID_PAYMENT_TYPES.includes(payment_type)) {
      throw new ApiError(400, `Invalid payment_type: '${payment_type}'. Allowed: ${VALID_PAYMENT_TYPES.join(', ')}`);
    }

    if (!VALID_STATUSES.includes(status)) {
      throw new ApiError(400, `Invalid status: '${status}'. Allowed: ${VALID_STATUSES.join(', ')}`);
    }

    const amountNum = round2(amount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      throw new ApiError(400, `Invalid amount: ${amount}. Must be > 0`);
    }

    if (method && !VALID_METHODS.includes(method)) {
      throw new ApiError(400, `Invalid method: '${method}'. Allowed: ${VALID_METHODS.join(', ')}`);
    }

    if (cash_register_id && bank_account_id) {
      throw new ApiError(400, 'لا يمكن ربط السند بصندوق نقدي وحساب بنكي معاً');
    }

    if (!currency_id) {
      throw new ApiError(400, 'currency_id is required');
    }
    const currencyCheck = await client.query(`SELECT id FROM currencies WHERE id = $1`, [currency_id]);
    if (!currencyCheck.rowCount) {
      throw new ApiError(400, `Currency ${currency_id} not found`);
    }

    if (invoice_id) {
      const invCheck = await client.query(
        `SELECT id FROM invoices WHERE id = $1 AND company_id = $2`,
        [invoice_id, companyId]
      );
      if (!invCheck.rowCount) {
        throw new ApiError(400, `Invoice ${invoice_id} not found in this company`);
      }
    }

    if (cash_register_id) {
      const regCheck = await client.query(
        `SELECT id, is_active FROM cash_registers WHERE id = $1 AND company_id = $2`,
        [cash_register_id, companyId]
      );
      if (!regCheck.rowCount) {
        throw new ApiError(400, `Cash register ${cash_register_id} not found in this company`);
      }
      if (!regCheck.rows[0].is_active) {
        throw new ApiError(400, 'Selected cash register is inactive');
      }
    }

    if (bank_account_id) {
      const baCheck = await client.query(
        `SELECT id, is_active FROM bank_accounts WHERE id = $1 AND company_id = $2`,
        [bank_account_id, companyId]
      );
      if (!baCheck.rowCount) {
        throw new ApiError(400, `Bank account ${bank_account_id} not found in this company`);
      }
      if (!baCheck.rows[0].is_active) {
        throw new ApiError(400, 'Selected bank account is inactive');
      }
    }

    if (counter_account_id) {
      const caCheck = await client.query(
        `SELECT id, is_active FROM chart_of_accounts WHERE id = $1 AND company_id = $2`,
        [counter_account_id, companyId]
      );
      if (!caCheck.rowCount || !caCheck.rows[0].is_active) {
        throw new ApiError(400, 'الحساب المحاسبي المقابل غير موجود أو غير نشط');
      }
    }

    // السماح بعميل/مورد أو جهة أخرى (عبر counter_account_id)
    if (payment_type === 'receive' && !customer_id && !counter_account_id) {
      throw new ApiError(400, 'receive requires customer_id or counter_account_id');
    }
    if (payment_type === 'pay' && !supplier_id && !counter_account_id) {
      throw new ApiError(400, 'pay requires supplier_id or counter_account_id');
    }
    if (payment_type === 'credit_apply' && !customer_id) {
      throw new ApiError(400, 'credit_apply requires customer_id');
    }
    if (payment_type === 'refund' && !customer_id && !supplier_id) {
      throw new ApiError(400, 'refund requires customer_id or supplier_id');
    }

    const r = await client.query(
      `INSERT INTO payments (
        company_id, invoice_id, supplier_id, customer_id,
        cash_register_id, bank_account_id, cash_register_shift_id, bank_transaction_id,
        counter_account_id, party_name,
        payment_type, amount, currency_id, exchange_rate, payment_date,
        method, reference, voucher_number, external_reference,
        description, notes, status, journal_entry_id, idempotency_key,
        created_by, confirmed_by, confirmed_at, refund_of_payment_id
      )
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28)
      RETURNING *`,
      [
        companyId,
        invoice_id || null,
        supplier_id || null,
        customer_id || null,
        cash_register_id || null,
        bank_account_id || null,
        cash_register_shift_id || null,
        bank_transaction_id || null,
        counter_account_id || null,
        party_name || null,
        payment_type,
        amountNum,
        currency_id,
        Number(exchange_rate) > 0 ? Number(exchange_rate) : 1,
        payment_date || new Date().toISOString().slice(0, 10),
        method || null,
        reference || null,
        voucher_number || null,
        external_reference || null,
        description || null,
        notes || null,
        status,
        journal_entry_id || null,
        idempotency_key || null,
        created_by || null,
        status === 'confirmed' ? (confirmed_by || created_by || null) : null,
        status === 'confirmed' ? (confirmed_at || new Date()) : null,
        refund_of_payment_id || null,
      ]
    );

    return r.rows[0];
  }

  static async findById(client, companyId, id) {
    const executor = client || pool;
    const r = await executor.query(
      `SELECT
         p.*,
         c.name AS customer_name,
         s.name AS supplier_name,
         i.invoice_number,
         cr.name AS cash_register_name,
         cr.code AS cash_register_code,
         ba.bank_name,
         ba.account_name AS bank_account_name,
         ba.account_number AS bank_account_number,
         crs.shift_number,
         ca.code AS counter_account_code,
         ca.name AS counter_account_name,
         cu.code AS currency_code,
         cu.symbol AS currency_symbol,
         u.name AS created_by_name,
         uc.name AS confirmed_by_name,
         p2.voucher_number AS refunded_payment_voucher
       FROM payments p
       LEFT JOIN customers c ON c.id = p.customer_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       LEFT JOIN invoices i ON i.id = p.invoice_id
       LEFT JOIN cash_registers cr ON cr.id = p.cash_register_id
       LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id
       LEFT JOIN cash_register_shifts crs ON crs.id = p.cash_register_shift_id
       LEFT JOIN chart_of_accounts ca ON ca.id = p.counter_account_id
       LEFT JOIN currencies cu ON cu.id = p.currency_id
       LEFT JOIN users u ON u.id = p.created_by
       LEFT JOIN users uc ON uc.id = p.confirmed_by
       LEFT JOIN payments p2 ON p2.id = p.refund_of_payment_id
       WHERE p.id = $1 AND p.company_id = $2`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  static async getCustomerCredit(client, companyId, customerId) {
    if (!customerId) return 0;
    const executor = client || pool;
    const r = await executor.query(
      `SELECT
         COALESCE(SUM(
           CASE
             WHEN payment_type = 'receive' THEN amount
             WHEN payment_type = 'credit_apply' THEN -amount
             WHEN payment_type = 'refund' THEN -amount
             ELSE 0
           END
         ), 0)::numeric AS credit
       FROM payments
       WHERE company_id = $1
         AND customer_id = $2
         AND status = 'confirmed'`,
      [companyId, customerId]
    );
    return Number(r.rows[0].credit) || 0;
  }

  static async getSupplierBalance(client, companyId, supplierId) {
    if (!supplierId) return 0;
    const executor = client || pool;
    const r = await executor.query(
      `SELECT
         COALESCE(SUM(
           CASE
             WHEN payment_type = 'pay' THEN amount
             WHEN payment_type = 'refund' THEN -amount
             ELSE 0
           END
         ), 0)::numeric AS paid
       FROM payments
       WHERE company_id = $1
         AND supplier_id = $2
         AND status = 'confirmed'`,
      [companyId, supplierId]
    );
    return Number(r.rows[0].paid) || 0;
  }

  static async delete(client, companyId, id) {
    const lock = await client.query(
      `SELECT id, journal_entry_id FROM payments
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    if (!lock.rowCount) return null;

    if (lock.rows[0].journal_entry_id) {
      throw new ApiError(400, 'Cannot delete payment with journal entry. Reverse the journal entry first.');
    }

    const r = await client.query(
      `DELETE FROM payments
       WHERE id = $1 AND company_id = $2
       RETURNING id, invoice_id, cash_register_id, bank_account_id, voucher_number, amount, payment_type`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  static async list(companyId, filters = {}) {
    const {
      invoice_id,
      customer_id,
      supplier_id,
      cash_register_id,
      bank_account_id,
      cash_register_shift_id,
      payment_type,
      method,
      status,
      date_from,
      date_to,
      search,
      page = 1,
      limit = 20,
    } = filters;

    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
    const safePage = Math.max(Number(page) || 1, 1);
    const offset = (safePage - 1) * safeLimit;

    const params = [companyId];
    const conds = ['p.company_id = $1'];

    if (invoice_id) {
      params.push(invoice_id);
      conds.push(`p.invoice_id = $${params.length}`);
    }
    if (customer_id) {
      params.push(customer_id);
      conds.push(`p.customer_id = $${params.length}`);
    }
    if (supplier_id) {
      params.push(supplier_id);
      conds.push(`p.supplier_id = $${params.length}`);
    }
    if (cash_register_id) {
      params.push(cash_register_id);
      conds.push(`p.cash_register_id = $${params.length}`);
    }
    if (bank_account_id) {
      params.push(bank_account_id);
      conds.push(`p.bank_account_id = $${params.length}`);
    }
    if (cash_register_shift_id) {
      params.push(cash_register_shift_id);
      conds.push(`p.cash_register_shift_id = $${params.length}`);
    }
    if (payment_type) {
      if (!VALID_PAYMENT_TYPES.includes(payment_type)) {
        throw new ApiError(400, `Invalid payment_type: '${payment_type}'`);
      }
      params.push(payment_type);
      conds.push(`p.payment_type = $${params.length}`);
    }
    if (method) {
      if (!VALID_METHODS.includes(method)) {
        throw new ApiError(400, `Invalid method: '${method}'`);
      }
      params.push(method);
      conds.push(`p.method = $${params.length}`);
    }
    if (status) {
      if (!VALID_STATUSES.includes(status)) {
        throw new ApiError(400, `Invalid status: '${status}'`);
      }
      params.push(status);
      conds.push(`p.status = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conds.push(`p.payment_date >= $${params.length}`);
    }
    if (date_to) {
      params.push(date_to);
      conds.push(`p.payment_date <= $${params.length}`);
    }
    if (search && String(search).trim()) {
      params.push(`%${String(search).trim()}%`);
      const p = params.length;
      conds.push(`(
        p.voucher_number ILIKE $${p}
        OR p.reference ILIKE $${p}
        OR p.external_reference ILIKE $${p}
        OR p.description ILIKE $${p}
        OR p.party_name ILIKE $${p}
      )`);
    }

    const where = conds.join(' AND ');
    params.push(safeLimit, offset);
    const lm = params.length - 1;
    const off = params.length;

    const { rows } = await pool.query(
      `SELECT
         p.id, p.voucher_number, p.payment_type, p.amount, p.exchange_rate,
         p.payment_date, p.method, p.status, p.reference, p.external_reference,
         p.description, p.notes, p.party_name, p.created_at,
         p.invoice_id, i.invoice_number,
         p.customer_id, c.name AS customer_name,
         p.supplier_id, s.name AS supplier_name,
         p.cash_register_id, cr.name AS cash_register_name, cr.code AS cash_register_code,
         p.bank_account_id, ba.bank_name, ba.account_name AS bank_account_name,
         p.cash_register_shift_id, crs.shift_number,
         p.journal_entry_id, p.bank_transaction_id,
         p.allocated_amount,
          ROUND(p.amount - p.allocated_amount, 2) AS unallocated_amount,
         p.payment_group_id,
         cu.code AS currency_code, cu.symbol AS currency_symbol,
         u.name AS created_by_name
       FROM payments p
       LEFT JOIN invoices i ON i.id = p.invoice_id
       LEFT JOIN customers c ON c.id = p.customer_id
       LEFT JOIN suppliers s ON s.id = p.supplier_id
       LEFT JOIN cash_registers cr ON cr.id = p.cash_register_id
       LEFT JOIN bank_accounts ba ON ba.id = p.bank_account_id
       LEFT JOIN cash_register_shifts crs ON crs.id = p.cash_register_shift_id
       LEFT JOIN currencies cu ON cu.id = p.currency_id
       LEFT JOIN users u ON u.id = p.created_by
       WHERE ${where}
       ORDER BY p.payment_date DESC, p.created_at DESC
       LIMIT $${lm} OFFSET $${off}`,
      params
    );

    const countRes = await pool.query(
      `SELECT COUNT(*)::int AS total FROM payments p WHERE ${where}`,
      params.slice(0, -2)
    );

    return {
      items: rows,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total: countRes.rows[0].total,
        pages: Math.ceil(countRes.rows[0].total / safeLimit),
      },
    };
  }
}

module.exports = Payment;
module.exports.VALID_STATUSES = VALID_STATUSES;
module.exports.VALID_PAYMENT_TYPES = VALID_PAYMENT_TYPES;
module.exports.VALID_METHODS = VALID_METHODS;