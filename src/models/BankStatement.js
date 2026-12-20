// models/BankStatement.js
const {
  withTenantRead,
  round2,
  paginate,
} = require('../services/treasury/treasuryHelper');
const ApiError = require('../errors/ApiError');

function toFiniteNumber(val, fallback = 0) {
  if (val === undefined || val === null || val === '') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) {
    throw new ApiError(400, 'قيمة رقمية غير صالحة في كشف الحساب البنكي');
  }
  return n;
}

class BankStatement {
  static async listImports(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const { bank_account_id, status, page = 1, limit = 20 } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit);

      const params = [companyId];
      const conds = ['i.company_id = $1'];

      if (bank_account_id) {
        params.push(bank_account_id);
        conds.push(`i.bank_account_id = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conds.push(`i.status = $${params.length}`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT
           i.*,
           ba.bank_name,
           ba.account_name AS bank_account_name,
           u.name AS imported_by_name
         FROM bank_statement_imports i
         JOIN bank_accounts ba ON ba.id = i.bank_account_id AND ba.company_id = i.company_id
         LEFT JOIN users u ON u.id = i.imported_by AND u.company_id = i.company_id
         WHERE ${where}
         ORDER BY i.imported_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM bank_statement_imports i WHERE ${where}`,
        params.slice(0, -2)
      );

      const total = countRes.rows[0].total;
      return {
        items: rows.rows,
        pagination: { page: pg, limit: lm, total, pages: Math.ceil(total / lm) },
      };
    });
  }

  static async listLines(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const {
        import_id, bank_account_id, match_status,
        date_from, date_to, page = 1, limit = 50,
      } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit, 200);

      const params = [companyId];
      const conds = ['l.company_id = $1'];

      if (import_id) {
        params.push(import_id);
        conds.push(`l.import_id = $${params.length}`);
      }
      if (bank_account_id) {
        params.push(bank_account_id);
        conds.push(`l.bank_account_id = $${params.length}`);
      }
      if (match_status) {
        params.push(match_status);
        conds.push(`l.match_status = $${params.length}`);
      }
      if (date_from) {
        params.push(date_from);
        conds.push(`l.transaction_date >= $${params.length}`);
      }
      if (date_to) {
        params.push(date_to);
        conds.push(`l.transaction_date <= $${params.length}`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT l.*,
           (GREATEST(l.debit_amount, l.credit_amount) - COALESCE(l.matched_amount, 0))::numeric AS remaining_amount
         FROM bank_statement_lines l
         WHERE ${where}
         ORDER BY l.transaction_date ASC, l.line_number ASC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM bank_statement_lines l WHERE ${where}`,
        params.slice(0, -2)
      );

      const total = countRes.rows[0].total;
      return {
        items: rows.rows,
        pagination: { page: pg, limit: lm, total, pages: Math.ceil(total / lm) },
      };
    });
  }

  static async createImport(client, companyId, data) {
    const opening = toFiniteNumber(data.opening_balance);
    const closing = toFiniteNumber(data.closing_balance);

    const r = await client.query(
      `INSERT INTO bank_statement_imports (
         company_id, import_number, bank_account_id, file_name, file_path,
         file_type, file_hash, period_from, period_to, opening_balance,
         closing_balance, total_lines, imported_by, status
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'processing')
       RETURNING *`,
      [
        companyId,
        data.import_number,
        data.bank_account_id,
        data.file_name,
        data.file_path || null,
        data.file_type,
        data.file_hash || null,
        data.period_from,
        data.period_to,
        round2(opening),
        round2(closing),
        Math.max(0, Number(data.total_lines || 0)),
        data.imported_by || null,
      ]
    );
    return r.rows[0];
  }

  static async insertLineIgnoreDuplicate(client, companyId, importId, bankAccountId, line) {
    const debit = toFiniteNumber(line.debit_amount, 0);
    const credit = toFiniteNumber(line.credit_amount, 0);
    if (debit < 0 || credit < 0) {
      throw new ApiError(400, 'قيم المدين والدائن في سطر كشف الحساب لا يمكن أن تكون سالبة');
    }

    const r = await client.query(
      `INSERT INTO bank_statement_lines (
         company_id, import_id, bank_account_id, line_number,
         transaction_date, value_date, description, reference_number,
         debit_amount, credit_amount, running_balance,
         external_transaction_id, dedup_hash
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [
        companyId,
        importId,
        bankAccountId,
        line.line_number,
        line.transaction_date,
        line.value_date || line.transaction_date,
        line.description || null,
        line.reference_number || null,
        round2(debit),
        round2(credit),
        line.running_balance !== undefined && line.running_balance !== null
          ? round2(toFiniteNumber(line.running_balance))
          : null,
        line.external_transaction_id || null,
        line.dedup_hash || null,
      ]
    );
    return r.rowCount > 0;
  }
}

module.exports = BankStatement;