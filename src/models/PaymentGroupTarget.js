// models/PaymentGroupTarget.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

class PaymentGroupTarget {
  /**
   * ربط فاتورة مستهدفة بمجموعة الدفع
   */
  static async create(client, companyId, groupId, data) {
    const { invoice_id, allocated_amount } = data;

    if (!invoice_id) {
      throw new ApiError(400, 'invoice_id مطلوب');
    }
    const amt = round2(allocated_amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new ApiError(400, `allocated_amount غير صالح: ${allocated_amount}`);
    }

    const r = await client.query(
      `INSERT INTO payment_group_targets (company_id, payment_group_id, invoice_id, allocated_amount)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (payment_group_id, invoice_id) DO UPDATE
         SET allocated_amount = EXCLUDED.allocated_amount
       RETURNING *`,
      [companyId, groupId, invoice_id, amt]
    );
    return r.rows[0];
  }

  static async bulkCreate(client, companyId, groupId, targets = []) {
    const created = [];
    for (const t of targets) {
      created.push(await this.create(client, companyId, groupId, t));
    }
    return created;
  }

  static async findByGroupId(client, companyId, groupId) {
    const executor = client || pool;
    const r = await executor.query(
      `SELECT * FROM payment_group_targets
       WHERE payment_group_id = $1 AND company_id = $2
       ORDER BY id ASC`,
      [groupId, companyId]
    );
    return r.rows;
  }
}

module.exports = PaymentGroupTarget;
