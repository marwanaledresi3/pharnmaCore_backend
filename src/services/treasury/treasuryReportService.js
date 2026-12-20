// services/treasury/treasuryReportService.js
const ApiError = require('../../errors/ApiError');
const { withTenantRead, round2 } = require('./treasuryHelper');

const getDashboardSummary = async (companyId) => {
  return withTenantRead(companyId, async (client) => {
    const cashByCurrency = await client.query(
      `SELECT c.id AS currency_id, c.code, c.symbol,
              COUNT(cr.id)::int AS registers_count,
              COALESCE(SUM(vb.current_balance), 0)::numeric AS total_balance
       FROM cash_registers cr
       JOIN currencies c ON c.id = cr.currency_id
       LEFT JOIN v_cash_register_balances vb
         ON vb.cash_register_id = cr.id AND vb.company_id = cr.company_id
       WHERE cr.company_id = $1 AND cr.is_active = TRUE
       GROUP BY c.id, c.code, c.symbol`,
      [companyId]
    );

    const bankByCurrency = await client.query(
      `SELECT c.id AS currency_id, c.code, c.symbol,
              COUNT(ba.id)::int AS accounts_count,
              COALESCE(SUM(vb.current_balance), 0)::numeric AS total_balance
       FROM bank_accounts ba
       JOIN currencies c ON c.id = ba.currency_id
       LEFT JOIN v_bank_account_balances vb
         ON vb.bank_account_id = ba.id AND vb.company_id = ba.company_id
       WHERE ba.company_id = $1 AND ba.is_active = TRUE
       GROUP BY c.id, c.code, c.symbol`,
      [companyId]
    );

    const statsRes = await client.query(
      `SELECT
         (SELECT COUNT(*)::int FROM payments
          WHERE company_id = $1 AND payment_date = CURRENT_DATE AND status <> 'cancelled') AS today_payments,
         (SELECT COUNT(*)::int FROM cash_transfers
          WHERE company_id = $1 AND status IN ('pending_approval', 'approved', 'in_transit')) AS pending_transfers,
         (SELECT COUNT(*)::int FROM cash_register_shifts
          WHERE company_id = $1 AND status = 'open') AS open_shifts,
         (SELECT COUNT(*)::int FROM cash_register_shifts
          WHERE company_id = $1 AND status = 'pending_review') AS shifts_pending_review,
         (SELECT COUNT(*)::int FROM cheques
          WHERE company_id = $1 AND status IN ('received', 'issued', 'deposited', 'under_collection')
            AND due_date <= CURRENT_DATE + interval '7 days') AS due_cheques_7d`,
      [companyId]
    );

    return {
      cash_by_currency: cashByCurrency.rows,
      bank_by_currency: bankByCurrency.rows,
      counters: statsRes.rows[0],
    };
  });
};

const getLiquidityReport = async (companyId) => {
  return withTenantRead(companyId, async (client) => {
    const registers = await client.query(
      `SELECT vb.*, c.code AS currency_code, c.symbol AS currency_symbol, b.name AS branch_name
       FROM v_cash_register_balances vb
       JOIN currencies c ON c.id = vb.currency_id
       LEFT JOIN branches b ON b.id = vb.branch_id AND b.company_id = vb.company_id
       WHERE vb.company_id = $1
       ORDER BY c.code, vb.name`,
      [companyId]
    );

    const banks = await client.query(
      `SELECT vb.*, c.code AS currency_code, c.symbol AS currency_symbol, b.name AS branch_name
       FROM v_bank_account_balances vb
       JOIN currencies c ON c.id = vb.currency_id
       LEFT JOIN branches b ON b.id = vb.branch_id AND b.company_id = vb.company_id
       WHERE vb.company_id = $1
       ORDER BY c.code, vb.bank_name, vb.account_name`,
      [companyId]
    );

    const totalsByCurrency = {};
    for (const r of registers.rows) {
      totalsByCurrency[r.currency_code] = totalsByCurrency[r.currency_code] || {
        currency_code: r.currency_code,
        currency_symbol: r.currency_symbol,
        cash_total: 0,
        bank_total: 0,
        grand_total: 0,
      };
      totalsByCurrency[r.currency_code].cash_total = round2(
        totalsByCurrency[r.currency_code].cash_total + Number(r.current_balance || 0)
      );
    }
    for (const b of banks.rows) {
      totalsByCurrency[b.currency_code] = totalsByCurrency[b.currency_code] || {
        currency_code: b.currency_code,
        currency_symbol: b.currency_symbol,
        cash_total: 0,
        bank_total: 0,
        grand_total: 0,
      };
      totalsByCurrency[b.currency_code].bank_total = round2(
        totalsByCurrency[b.currency_code].bank_total + Number(b.current_balance || 0)
      );
    }
    for (const key of Object.keys(totalsByCurrency)) {
      const row = totalsByCurrency[key];
      row.grand_total = round2(row.cash_total + row.bank_total);
    }

    return {
      cash_registers: registers.rows,
      bank_accounts: banks.rows,
      totals_by_currency: Object.values(totalsByCurrency),
    };
  });
};

const getShiftVariancesReport = async (companyId, { cash_register_id, date_from, date_to } = {}) => {
  if (date_from && date_to && date_from > date_to) {
    throw new ApiError(400, 'تاريخ البداية (date_from) يجب أن يكون أقل من أو يساوي تاريخ النهاية (date_to)');
  }

  return withTenantRead(companyId, async (client) => {
    const params = [companyId];
    const conds = ['s.company_id = $1', "s.status IN ('pending_review', 'closed')"];

    if (cash_register_id) {
      params.push(cash_register_id);
      conds.push(`s.cash_register_id = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conds.push(`s.closed_at::date >= $${params.length}::date`);
    }
    if (date_to) {
      params.push(date_to);
      conds.push(`s.closed_at::date <= $${params.length}::date`);
    }

    const rows = await client.query(
      `SELECT s.*, cr.name AS cash_register_name, c.code AS currency_code,
              uo.name AS opened_by_name, uc.name AS closed_by_name, ur.name AS reviewed_by_name
       FROM cash_register_shifts s
       JOIN cash_registers cr ON cr.id = s.cash_register_id AND cr.company_id = s.company_id
       JOIN currencies c ON c.id = cr.currency_id
       LEFT JOIN users uo ON uo.id = s.opened_by AND uo.company_id = s.company_id
       LEFT JOIN users uc ON uc.id = s.closed_by AND uc.company_id = s.company_id
       LEFT JOIN users ur ON ur.id = s.reviewed_by AND ur.company_id = s.company_id
       WHERE ${conds.join(' AND ')}
       ORDER BY s.closed_at DESC`,
      params
    );
    return rows.rows;
  });
};

module.exports = {
  getDashboardSummary,
  getLiquidityReport,
  getShiftVariancesReport,
};