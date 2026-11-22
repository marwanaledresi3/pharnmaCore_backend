// models/BankAccount.js
const {
  withTenantRead,
  round2,
  paginate,
} = require('../services/treasury/treasuryHelper');
const ApiError = require('../errors/ApiError');

class BankAccount {
  static async list(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const { branch_id, currency_id, is_active, search, page = 1, limit = 50 } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit, 100);

      const params = [companyId];
      const conds = ['ba.company_id = $1'];

      if (branch_id) {
        params.push(branch_id);
        conds.push(`ba.branch_id = $${params.length}`);
      }
      if (currency_id) {
        params.push(currency_id);
        conds.push(`ba.currency_id = $${params.length}`);
      }
      if (is_active !== undefined) {
        params.push(is_active === true || is_active === 'true');
        conds.push(`ba.is_active = $${params.length}`);
      }
      if (search && String(search).trim()) {
        params.push(`%${String(search).trim()}%`);
        const p = params.length;
        conds.push(`(
          ba.bank_name ILIKE $${p}
          OR ba.account_name ILIKE $${p}
          OR ba.account_number ILIKE $${p}
          OR ba.iban ILIKE $${p}
          OR ba.code ILIKE $${p}
        )`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rowsRes = await client.query(
        `SELECT
           ba.*,
           coa.code AS gl_account_code,
           coa.name AS gl_account_name,
           b.name   AS branch_name,
           c.code   AS currency_code,
           c.symbol AS currency_symbol,
           COALESCE(vb.total_in, 0)::numeric        AS total_in,
           COALESCE(vb.total_out, 0)::numeric       AS total_out,
           COALESCE(vb.current_balance, ba.opening_balance)::numeric AS current_balance
         FROM bank_accounts ba
         JOIN chart_of_accounts coa ON coa.id = ba.account_id
         JOIN currencies c ON c.id = ba.currency_id
         LEFT JOIN branches b ON b.id = ba.branch_id
         LEFT JOIN v_bank_account_balances vb ON vb.bank_account_id = ba.id
         WHERE ${where}
         ORDER BY ba.is_default DESC, ba.is_active DESC, ba.bank_name ASC, ba.account_name ASC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM bank_accounts ba WHERE ${where}`,
        params.slice(0, -2)
      );

      const total = countRes.rows[0].total;
      return {
        items: rowsRes.rows,
        pagination: { page: pg, limit: lm, total, pages: Math.ceil(total / lm) },
      };
    });
  }

  static async findById(client, companyId, id) {
    const exec = async (db) => {
      const r = await db.query(
        `SELECT
           ba.*,
           coa.code AS gl_account_code,
           coa.name AS gl_account_name,
           b.name   AS branch_name,
           c.code   AS currency_code,
           c.symbol AS currency_symbol,
           COALESCE(vb.total_in, 0)::numeric        AS total_in,
           COALESCE(vb.total_out, 0)::numeric       AS total_out,
           COALESCE(vb.current_balance, ba.opening_balance)::numeric AS current_balance
         FROM bank_accounts ba
         JOIN chart_of_accounts coa ON coa.id = ba.account_id
         JOIN currencies c ON c.id = ba.currency_id
         LEFT JOIN branches b ON b.id = ba.branch_id
         LEFT JOIN v_bank_account_balances vb ON vb.bank_account_id = ba.id
         WHERE ba.id = $1 AND ba.company_id = $2`,
        [id, companyId]
      );
      return r.rows[0] || null;
    };

    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  /**
   * قفل الحساب البنكي وحساب رصيده الدقيق داخل المعاملة لمنع السحب على المكشوف عند التزامن
   */
  static async lockAndGetBalance(client, companyId, bankAccountId) {
    const accRes = await client.query(
      `SELECT * FROM bank_accounts
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [bankAccountId, companyId]
    );
    if (!accRes.rowCount) {
      throw new ApiError(404, 'الحساب البنكي غير موجود');
    }
    const account = accRes.rows[0];
    if (!account.is_active) {
      throw new ApiError(400, `الحساب البنكي "${account.account_name}" غير نشط`);
    }

    const balRes = await client.query(
      `SELECT COALESCE(SUM(
         CASE WHEN direction = 'in' THEN amount ELSE -amount END
       ), 0)::numeric AS net_movements
       FROM bank_account_transactions
       WHERE bank_account_id = $1
         AND company_id = $2
         AND status = 'posted'`,
      [bankAccountId, companyId]
    );

    const currentBalance = round2(
      Number(account.opening_balance) + Number(balRes.rows[0].net_movements)
    );

    return { account, currentBalance };
  }

  static async create(client, companyId, data) {
    const r = await client.query(
      `INSERT INTO bank_accounts (
         company_id, branch_id, code, bank_name, account_name, account_number,
         iban, swift_code, currency_id, account_id,
         opening_balance, opening_balance_date, opening_journal_entry_id,
         contact_person, contact_phone, contact_email,
         is_default, is_active, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
       RETURNING *`,
      [
        companyId,
        data.branch_id || null,
        data.code || null,
        data.bank_name,
        data.account_name,
        data.account_number,
        data.iban || null,
        data.swift_code || null,
        data.currency_id,
        data.account_id,
        round2(data.opening_balance || 0),
        data.opening_balance_date || null,
        data.opening_journal_entry_id || null,
        data.contact_person || null,
        data.contact_phone || null,
        data.contact_email || null,
        Boolean(data.is_default),
        data.is_active ?? true,
        data.notes || null,
        data.created_by || null,
      ]
    );
    return r.rows[0];
  }

  static async update(client, companyId, id, data) {
    const allowed = [
      'branch_id', 'code', 'bank_name', 'account_name', 'account_number',
      'iban', 'swift_code', 'contact_person', 'contact_phone', 'contact_email',
      'is_default', 'is_active', 'notes',
    ];
    const fields = [];
    const params = [];

    for (const k of allowed) {
      if (data[k] !== undefined) {
        params.push(data[k]);
        fields.push(`${k} = $${params.length}`);
      }
    }

    if (!fields.length) return null;

    params.push(id, companyId);
    const r = await client.query(
      `UPDATE bank_accounts
       SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}
       RETURNING *`,
      params
    );
    return r.rows[0] || null;
  }

  static async hasPostedActivity(client, companyId, id) {
    const r = await client.query(
      `SELECT (
         EXISTS (SELECT 1 FROM bank_account_transactions WHERE bank_account_id = $1 AND company_id = $2)
         OR EXISTS (SELECT 1 FROM payments WHERE bank_account_id = $1 AND company_id = $2)
         OR EXISTS (SELECT 1 FROM cheques WHERE bank_account_id = $1 AND company_id = $2)
         OR EXISTS (SELECT 1 FROM cash_transfers WHERE (from_bank_account_id = $1 OR to_bank_account_id = $1) AND company_id = $2)
       ) AS has_activity`,
      [id, companyId]
    );
    return r.rows[0].has_activity;
  }
}

module.exports = BankAccount;