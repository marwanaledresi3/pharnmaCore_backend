// models/BankTransaction.js
const {
  withTenantRead,
  round2,
  paginate,
} = require('../services/treasury/treasuryHelper');
const ApiError = require('../errors/ApiError');

class BankTransaction {
  static async list(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const {
        bank_account_id, transaction_type, direction, status,
        date_from, date_to, search, page = 1, limit = 20,
      } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit);

      const params = [companyId];
      const conds = ['t.company_id = $1'];

      if (bank_account_id) {
        params.push(bank_account_id);
        conds.push(`t.bank_account_id = $${params.length}`);
      }
      if (transaction_type) {
        params.push(transaction_type);
        conds.push(`t.transaction_type = $${params.length}`);
      }
      if (direction) {
        params.push(direction);
        conds.push(`t.direction = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conds.push(`t.status = $${params.length}`);
      }
      if (date_from) {
        params.push(date_from);
        conds.push(`t.transaction_date >= $${params.length}`);
      }
      if (date_to) {
        params.push(date_to);
        conds.push(`t.transaction_date <= $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const p = params.length;
        conds.push(`(
          t.transaction_number ILIKE $${p}
          OR t.reference_number ILIKE $${p}
          OR t.description ILIKE $${p}
        )`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT
           t.*,
           ba.bank_name,
           ba.account_name AS bank_account_name,
           ba.account_number AS bank_account_number,
           c.code   AS currency_code,
           c.symbol AS currency_symbol,
           ca.code  AS counter_account_code,
           ca.name  AS counter_account_name,
           u.name   AS created_by_name
         FROM bank_account_transactions t
         JOIN bank_accounts ba ON ba.id = t.bank_account_id AND ba.company_id = t.company_id
         JOIN currencies c ON c.id = t.currency_id
         LEFT JOIN chart_of_accounts ca
           ON ca.id = t.counter_account_id AND ca.company_id = t.company_id
         LEFT JOIN users u ON u.id = t.created_by AND u.company_id = t.company_id
         WHERE ${where}
         ORDER BY t.transaction_date DESC, t.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM bank_account_transactions t WHERE ${where}`,
        params.slice(0, -2)
      );

      const total = countRes.rows[0].total;
      return {
        items: rows.rows,
        pagination: { page: pg, limit: lm, total, pages: Math.ceil(total / lm) },
      };
    });
  }

  static async findById(client, companyId, id) {
    const exec = async (db) => {
      const r = await db.query(
        `SELECT
           t.*,
           ba.bank_name,
           ba.account_name AS bank_account_name,
           ba.account_id   AS bank_gl_account_id,
           c.code   AS currency_code,
           c.symbol AS currency_symbol,
           ca.code  AS counter_account_code,
           ca.name  AS counter_account_name
         FROM bank_account_transactions t
         JOIN bank_accounts ba ON ba.id = t.bank_account_id AND ba.company_id = t.company_id
         JOIN currencies c ON c.id = t.currency_id
         LEFT JOIN chart_of_accounts ca
           ON ca.id = t.counter_account_id AND ca.company_id = t.company_id
         WHERE t.id = $1 AND t.company_id = $2`,
        [id, companyId]
      );
      return r.rows[0] || null;
    };
    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  static async create(client, companyId, data) {
    const amount = Number(data.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new ApiError(400, 'مبلغ الحركة البنكية يجب أن يكون أكبر من صفر');
    }
    const exchangeRate =
      data.exchange_rate !== undefined && data.exchange_rate !== null
        ? Number(data.exchange_rate)
        : 1;
    if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
      throw new ApiError(400, 'سعر الصرف غير صالح');
    }

    const status = data.status || 'draft';

    const r = await client.query(
      `INSERT INTO bank_account_transactions (
         company_id, bank_account_id, transaction_number, transaction_date, value_date,
         transaction_type, direction, amount, currency_id, exchange_rate,
         counter_account_id, source_type, source_id, movement_stage, reference_number,
         journal_entry_id, reversal_of_id, status, description, idempotency_key,
         created_by, posted_by, posted_at
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)
       RETURNING *`,
      [
        companyId,
        data.bank_account_id,
        data.transaction_number,
        data.transaction_date,
        data.value_date || data.transaction_date,
        data.transaction_type,
        data.direction,
        round2(amount),
        data.currency_id,
        exchangeRate,
        data.counter_account_id || null,
        data.source_type,
        data.source_id || null,
        data.movement_stage || 'cleared',
        data.reference_number || null,
        data.journal_entry_id || null,
        data.reversal_of_id || null,
        status,
        data.description || null,
        data.idempotency_key || null,
        data.created_by || null,
        status === 'posted' ? (data.posted_by || data.created_by || null) : null,
        status === 'posted' ? new Date() : null,
      ]
    );
    return r.rows[0];
  }
}

module.exports = BankTransaction;