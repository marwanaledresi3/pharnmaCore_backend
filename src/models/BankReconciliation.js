// models/BankReconciliation.js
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
    throw new ApiError(400, 'قيمة رقمية غير صالحة في التسوية البنكية');
  }
  return n;
}

class BankReconciliation {
  static async list(companyId, filters = {}) {
    return withTenantRead(companyId, async (client) => {
      const { bank_account_id, status, page = 1, limit = 20 } = filters;
      const { page: pg, limit: lm, offset } = paginate(page, limit);

      const params = [companyId];
      const conds = ['r.company_id = $1'];

      if (bank_account_id) {
        params.push(bank_account_id);
        conds.push(`r.bank_account_id = $${params.length}`);
      }
      if (status) {
        params.push(status);
        conds.push(`r.status = $${params.length}`);
      }

      const where = conds.join(' AND ');
      params.push(lm, offset);

      const rows = await client.query(
        `SELECT
           r.*,
           ba.bank_name,
           ba.account_name AS bank_account_name,
           ba.account_number AS bank_account_number,
           c.code AS currency_code,
           uc.name AS created_by_name,
           ua.name AS approved_by_name
         FROM bank_reconciliations r
         JOIN bank_accounts ba ON ba.id = r.bank_account_id AND ba.company_id = r.company_id
         JOIN currencies c ON c.id = ba.currency_id
         LEFT JOIN users uc ON uc.id = r.created_by AND uc.company_id = r.company_id
         LEFT JOIN users ua ON ua.id = r.approved_by AND ua.company_id = r.company_id
         WHERE ${where}
         ORDER BY r.period_to DESC, r.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
      );

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS total FROM bank_reconciliations r WHERE ${where}`,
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
           r.*,
           ba.bank_name,
           ba.account_name AS bank_account_name,
           ba.account_number AS bank_account_number,
           c.code AS currency_code
         FROM bank_reconciliations r
         JOIN bank_accounts ba ON ba.id = r.bank_account_id AND ba.company_id = r.company_id
         JOIN currencies c ON c.id = ba.currency_id
         WHERE r.id = $1 AND r.company_id = $2`,
        [id, companyId]
      );
      if (!r.rowCount) return null;

      const itemsRes = await db.query(
        `SELECT
           bri.*,
           bsl.transaction_date AS statement_date,
           bsl.description AS statement_description,
           bsl.reference_number AS statement_reference,
           bsl.debit_amount AS statement_debit,
           bsl.credit_amount AS statement_credit,
           bat.transaction_number AS book_transaction_number,
           bat.transaction_date AS book_date,
           bat.direction AS book_direction,
           bat.amount AS book_amount,
           bat.description AS book_description
         FROM bank_reconciliation_items bri
         LEFT JOIN bank_statement_lines bsl
           ON bsl.id = bri.statement_line_id AND bsl.company_id = bri.company_id
         LEFT JOIN bank_account_transactions bat
           ON bat.id = bri.bank_transaction_id AND bat.company_id = bri.company_id
         WHERE bri.reconciliation_id = $1 AND bri.company_id = $2
         ORDER BY bri.created_at ASC`,
        [id, companyId]
      );

      return { ...r.rows[0], items: itemsRes.rows };
    };
    if (client) return exec(client);
    return withTenantRead(companyId, exec);
  }

  static async create(client, companyId, data) {
    const stmtOpen = toFiniteNumber(data.statement_opening_balance, 0);
    const stmtClose = toFiniteNumber(data.statement_closing_balance);
    const bookOpen = toFiniteNumber(data.book_opening_balance, 0);
    const bookClose = toFiniteNumber(data.book_closing_balance);
    const diff =
      data.unreconciled_difference !== undefined && data.unreconciled_difference !== null
        ? toFiniteNumber(data.unreconciled_difference)
        : stmtClose - bookClose;

    const r = await client.query(
      `INSERT INTO bank_reconciliations (
         company_id, reconciliation_number, bank_account_id, statement_import_id,
         period_from, period_to, statement_opening_balance, statement_closing_balance,
         book_opening_balance, book_closing_balance, unreconciled_difference,
         status, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'draft',$12,$13)
       RETURNING *`,
      [
        companyId,
        data.reconciliation_number,
        data.bank_account_id,
        data.statement_import_id || null,
        data.period_from,
        data.period_to,
        round2(stmtOpen),
        round2(stmtClose),
        round2(bookOpen),
        round2(bookClose),
        round2(diff),
        data.notes || null,
        data.created_by || null,
      ]
    );
    return r.rows[0];
  }

  static async addItem(client, companyId, data) {
    const matchedAmount = toFiniteNumber(data.matched_amount);
    const differenceAmount = toFiniteNumber(data.difference_amount, 0);

    const r = await client.query(
      `INSERT INTO bank_reconciliation_items (
         company_id, reconciliation_id, statement_line_id, bank_transaction_id,
         matched_amount, match_type, match_status, difference_amount, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       RETURNING *`,
      [
        companyId,
        data.reconciliation_id,
        data.statement_line_id || null,
        data.bank_transaction_id || null,
        round2(matchedAmount),
        data.match_type || 'exact',
        data.match_status || 'matched',
        round2(differenceAmount),
        data.notes || null,
        data.created_by || null,
      ]
    );
    return r.rows[0];
  }
}

module.exports = BankReconciliation;