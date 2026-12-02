// models/PaymentGroupLine.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

const VALID_METHODS = ['cash', 'bank', 'cheque', 'card', 'wallet', 'credit_balance'];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

class PaymentGroupLine {
  /**
   * إنشاء بند دفع واحد داخل مجموعة
   */
  static async create(client, companyId, groupId, data) {
    const {
      method,
      amount,
      cash_register_id = null,
      cash_register_shift_id = null,
      bank_account_id = null,
      source_payment_id = null,
      cheque_number = null,
      cheque_issue_date = null,
      cheque_due_date = null,
      drawer_bank_name = null,
      drawer_name = null,
      beneficiary_name = null,
      reference = null,
      notes = null,
      sort_order = 0,
    } = data;

    if (!VALID_METHODS.includes(method)) {
      throw new ApiError(400, `method غير صالح: ${method}. المسموح: ${VALID_METHODS.join(', ')}`);
    }
    const amt = round2(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      throw new ApiError(400, `amount غير صالح: ${amount}`);
    }

    // التحقق من المتطلبات حسب method
    if (method === 'cash' && !cash_register_id) {
      throw new ApiError(400, 'cash_register_id مطلوب لطريقة cash');
    }
    if (['bank', 'card', 'wallet'].includes(method) && !bank_account_id) {
      throw new ApiError(400, `bank_account_id مطلوب لطريقة ${method}`);
    }
    if (method === 'credit_balance' && !source_payment_id) {
      throw new ApiError(400, 'source_payment_id مطلوب لطريقة credit_balance');
    }
    if (method === 'cheque') {
      if (!cheque_number) throw new ApiError(400, 'cheque_number مطلوب لطريقة cheque');
      if (!cheque_due_date) throw new ApiError(400, 'cheque_due_date مطلوب لطريقة cheque');
      if (!cheque_issue_date) throw new ApiError(400, 'cheque_issue_date مطلوب لطريقة cheque');
    }

    const r = await client.query(
      `INSERT INTO payment_group_lines (
        company_id, payment_group_id, method, amount,
        cash_register_id, cash_register_shift_id, bank_account_id,
        source_payment_id,
        cheque_number, cheque_issue_date, cheque_due_date,
        drawer_bank_name, drawer_name, beneficiary_name,
        reference, notes, sort_order
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
      RETURNING *`,
      [
        companyId,
        groupId,
        method,
        amt,
        cash_register_id || null,
        cash_register_shift_id || null,
        bank_account_id || null,
        source_payment_id || null,
        cheque_number || null,
        cheque_issue_date || null,
        cheque_due_date || null,
        drawer_bank_name || null,
        drawer_name || null,
        beneficiary_name || null,
        reference || null,
        notes || null,
        Number(sort_order) || 0,
      ]
    );
    return r.rows[0];
  }

  static async bulkCreate(client, companyId, groupId, lines = []) {
    const created = [];
    for (let i = 0; i < lines.length; i++) {
      const line = { ...lines[i], sort_order: lines[i].sort_order ?? i + 1 };
      created.push(await this.create(client, companyId, groupId, line));
    }
    return created;
  }

  static async findByGroupId(client, companyId, groupId) {
    const executor = client || pool;
    const r = await executor.query(
      `SELECT * FROM payment_group_lines
       WHERE payment_group_id = $1 AND company_id = $2
       ORDER BY sort_order ASC, id ASC`,
      [groupId, companyId]
    );
    return r.rows;
  }
}

module.exports = PaymentGroupLine;
module.exports.VALID_METHODS = VALID_METHODS;
