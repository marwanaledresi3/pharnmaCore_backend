// models/Cheque.js
const {
  withTenantRead,
  round2,
  paginate,
} = require('../services/treasury/treasuryHelper');
const ApiError = require('../errors/ApiError');

class Cheque {
  static async list(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const {
        cheque_type, status, bank_account_id,
        customer_id, supplier_id, due_from, due_to, search,
        page = 1, limit = 20,
      } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit);

      const params = [companyId];
      const conds = ['ch.company_id = $1'];

      if (cheque_type) {
        params.push(cheque_type);
        conds.push(`ch.cheque_type = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conds.push(`ch.status = $${params.length}`);
      }
      if (bank_account_id) {
        params.push(bank_account_id);
        conds.push(`ch.bank_account_id = $${params.length}`);
      }
      if (customer_id) {
        params.push(customer_id);
        conds.push(`ch.customer_id = $${params.length}`);
      }
      if (supplier_id) {
        params.push(supplier_id);
        conds.push(`ch.supplier_id = $${params.length}`);
      }
      if (due_from) {
        params.push(due_from);
        conds.push(`ch.due_date >= $${params.length}`);
      }
      if (due_to) {
        params.push(due_to);
        conds.push(`ch.due_date <= $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const p = params.length;
        conds.push(`(
          ch.cheque_number ILIKE $${p}
          OR ch.cheque_record_number ILIKE $${p}
          OR ch.drawer_name ILIKE $${p}
          OR ch.beneficiary_name ILIKE $${p}
          OR ch.drawer_bank_name ILIKE $${p}
        )`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT
           ch.*,
           ba.bank_name AS company_bank_name,
           ba.account_name AS company_account_name,
           cu.code AS currency_code,
           cu.symbol AS currency_symbol,
           c.name AS customer_name,
           s.name AS supplier_name
         FROM cheques ch
         LEFT JOIN bank_accounts ba ON ba.id = ch.bank_account_id AND ba.company_id = ch.company_id
         JOIN currencies cu ON cu.id = ch.currency_id
         LEFT JOIN customers c ON c.id = ch.customer_id AND c.company_id = ch.company_id
         LEFT JOIN suppliers s ON s.id = ch.supplier_id AND s.company_id = ch.company_id
         WHERE ${where}
         ORDER BY ch.due_date ASC, ch.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM cheques ch WHERE ${where}`,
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
           ch.*,
           ba.bank_name AS company_bank_name,
           ba.account_name AS company_account_name,
           cu.code AS currency_code,
           cu.symbol AS currency_symbol,
           c.name AS customer_name,
           s.name AS supplier_name
         FROM cheques ch
         LEFT JOIN bank_accounts ba ON ba.id = ch.bank_account_id AND ba.company_id = ch.company_id
         JOIN currencies cu ON cu.id = ch.currency_id
         LEFT JOIN customers c ON c.id = ch.customer_id AND c.company_id = ch.company_id
         LEFT JOIN suppliers s ON s.id = ch.supplier_id AND s.company_id = ch.company_id
         WHERE ch.id = $1 AND ch.company_id = $2`,
        [id, companyId]
      );
      if (!r.rowCount) return null;

      const hist = await db.query(
        `SELECT h.*, u.name AS changed_by_name
         FROM cheque_status_history h
         LEFT JOIN users u ON u.id = h.changed_by AND u.company_id = h.company_id
         WHERE h.cheque_id = $1 AND h.company_id = $2
         ORDER BY h.changed_at ASC`,
        [id, companyId]
      );

      return { ...r.rows[0], history: hist.rows };
    };
    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  static async create(client, companyId, data) {
    const amount = Number(data.amount);
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new ApiError(400, 'قيمة الشيك يجب أن تكون أكبر من صفر');
    }
    const exchangeRate =
      data.exchange_rate !== undefined && data.exchange_rate !== null
        ? Number(data.exchange_rate)
        : 1;
    if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
      throw new ApiError(400, 'سعر الصرف غير صالح');
    }

    const r = await client.query(
      `INSERT INTO cheques (
         company_id, cheque_record_number, cheque_number, cheque_type,
         bank_account_id, drawer_bank_name, drawer_name, beneficiary_name,
         customer_id, supplier_id, amount, currency_id, exchange_rate,
         issue_date, due_date, received_date, deposit_date,
         payment_id, journal_entry_id, status, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
       RETURNING *`,
      [
        companyId,
        data.cheque_record_number,
        data.cheque_number,
        data.cheque_type,
        data.bank_account_id || null,
        data.drawer_bank_name || null,
        data.drawer_name || null,
        data.beneficiary_name || null,
        data.customer_id || null,
        data.supplier_id || null,
        round2(amount),
        data.currency_id,
        exchangeRate,
        data.issue_date,
        data.due_date,
        data.received_date || null,
        data.deposit_date || null,
        data.payment_id || null,
        data.journal_entry_id || null,
        data.status || 'draft',
        data.notes || null,
        data.created_by || null,
      ]
    );
    return r.rows[0];
  }

  static async addHistory(client, companyId, data) {
    const r = await client.query(
      `INSERT INTO cheque_status_history (
         company_id, cheque_id, from_status, to_status,
         changed_by, reason, journal_entry_id, bank_transaction_id, notes
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [
        companyId,
        data.cheque_id,
        data.from_status || null,
        data.to_status,
        data.changed_by || null,
        data.reason || null,
        data.journal_entry_id || null,
        data.bank_transaction_id || null,
        data.notes || null,
      ]
    );
    return r.rows[0];
  }
}

module.exports = Cheque;