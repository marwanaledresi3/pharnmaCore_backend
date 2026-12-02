// models/PaymentAllocation.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

const VALID_STATUSES = ['active', 'reversed'];

class PaymentAllocation {
  static async findById(client, companyId, id) {
    const executor = client || pool;
    const r = await executor.query(
      `SELECT
         pa.*,
         i.invoice_number,
         i.invoice_type,
         i.total AS invoice_total,
         p.voucher_number AS payment_voucher,
         p.payment_type,
         p.method AS payment_method,
         p.payment_date,
         u.name AS created_by_name,
         ur.name AS reversed_by_name
       FROM payment_allocations pa
       JOIN invoices i ON i.id = pa.invoice_id
       JOIN payments p ON p.id = pa.payment_id
       LEFT JOIN users u ON u.id = pa.created_by
       LEFT JOIN users ur ON ur.id = pa.reversed_by
       WHERE pa.id = $1 AND pa.company_id = $2`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  static async findByPaymentId(client, companyId, paymentId, { status = null } = {}) {
    const executor = client || pool;
    const params = [companyId, paymentId];
    let statusFilter = '';
    if (status) {
      if (!VALID_STATUSES.includes(status)) throw new ApiError(400, 'status غير صالح');
      params.push(status);
      statusFilter = ` AND pa.status = $${params.length}`;
    }
    const r = await executor.query(
      `SELECT
         pa.id, pa.allocation_date, pa.allocated_amount, pa.invoice_amount,
         pa.allocation_exchange_rate, pa.status, pa.notes,
         pa.reversed_at, pa.reversal_reason,
         pa.created_at,
         i.invoice_number, i.invoice_type, i.total AS invoice_total,
         i.paid_amount AS invoice_paid_amount, i.status AS invoice_status
       FROM payment_allocations pa
       JOIN invoices i ON i.id = pa.invoice_id
       WHERE pa.company_id = $1 AND pa.payment_id = $2${statusFilter}
       ORDER BY pa.allocation_date DESC, pa.created_at DESC`,
      params
    );
    return r.rows;
  }

  static async findByInvoiceId(client, companyId, invoiceId, { status = null } = {}) {
    const executor = client || pool;
    const params = [companyId, invoiceId];
    let statusFilter = '';
    if (status) {
      if (!VALID_STATUSES.includes(status)) throw new ApiError(400, 'status غير صالح');
      params.push(status);
      statusFilter = ` AND pa.status = $${params.length}`;
    }
    const r = await executor.query(
      `SELECT
         pa.id, pa.allocation_date, pa.allocated_amount, pa.invoice_amount,
         pa.allocation_exchange_rate, pa.status, pa.notes,
         pa.reversed_at, pa.reversal_reason,
         pa.created_at,
         p.voucher_number AS payment_voucher,
         p.payment_type, p.method AS payment_method,
         p.payment_date, p.amount AS payment_amount
       FROM payment_allocations pa
       JOIN payments p ON p.id = pa.payment_id
       WHERE pa.company_id = $1 AND pa.invoice_id = $2${statusFilter}
       ORDER BY pa.allocation_date DESC, pa.created_at DESC`,
      params
    );
    return r.rows;
  }
}

module.exports = PaymentAllocation;
module.exports.VALID_STATUSES = VALID_STATUSES;
