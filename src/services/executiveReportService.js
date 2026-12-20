// services/costingReportService.js
const { pool } = require('../config/pool');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ═══════════════════════════════════════════════════════════════
// 1) ميزان المراجعة
// ═══════════════════════════════════════════════════════════════
async function trialBalance(companyId, { date_from, date_to, cost_center_id = null }, client = pool) {
  const r = await client.query(
    `SELECT * FROM fn_rpt_trial_balance($1, $2::date, $3::date, $4::uuid)`,
    [companyId, date_from, date_to, cost_center_id || null]
  );

  const totals = r.rows.reduce(
    (acc, row) => {
      acc.opening_debit += Number(row.opening_debit);
      acc.opening_credit += Number(row.opening_credit);
      acc.period_debit += Number(row.period_debit);
      acc.period_credit += Number(row.period_credit);
      acc.closing_debit += Number(row.closing_debit);
      acc.closing_credit += Number(row.closing_credit);
      return acc;
    },
    { opening_debit: 0, opening_credit: 0, period_debit: 0, period_credit: 0, closing_debit: 0, closing_credit: 0 }
  );
  Object.keys(totals).forEach((k) => { totals[k] = round2(totals[k]); });

  return { rows: r.rows, totals };
}

// ═══════════════════════════════════════════════════════════════
// 2) قائمة الدخل
// ═══════════════════════════════════════════════════════════════
async function incomeStatement(companyId, { from_date, to_date, cost_center_id = null }, client = pool) {
  const r = await client.query(
    `SELECT * FROM fn_rpt_income_statement($1, $2::date, $3::date, $4::uuid)`,
    [companyId, from_date, to_date, cost_center_id || null]
  );

  const revenues = r.rows.filter((x) => ['revenue', 'income'].includes(x.account_type));
  const cogs = r.rows.filter((x) => x.account_type === 'cogs');
  const expenses = r.rows.filter((x) => !['revenue', 'income', 'cogs'].includes(x.account_type));

  const total_revenue = round2(revenues.reduce((s, x) => s + Number(x.net_amount), 0));
  const total_cogs = round2(cogs.reduce((s, x) => s + Number(x.net_amount), 0));
  const total_expense = round2(expenses.reduce((s, x) => s + Number(x.net_amount), 0));

  return {
    from_date,
    to_date,
    revenues,
    cogs,
    expenses,
    totals: {
      total_revenue,
      total_cogs,
      gross_profit: round2(total_revenue - total_cogs),
      total_expense,
      net_profit: round2(total_revenue - total_cogs - total_expense),
    },
  };
}

// ═══════════════════════════════════════════════════════════════
// 3) تقرير الأعمار (AR/AP Aging)
// ═══════════════════════════════════════════════════════════════
async function agingReport(companyId, { party_type = 'customer', as_of_date = null }, client = pool) {
  const r = await client.query(
    `SELECT * FROM fn_rpt_ar_ap_aging($1, $2, COALESCE($3::date, CURRENT_DATE))`,
    [companyId, party_type, as_of_date || null]
  );

  const totals = r.rows.reduce(
    (acc, row) => {
      acc.total_due += Number(row.total_due);
      acc.current_bucket += Number(row.current_bucket);
      acc.days_1_30 += Number(row.days_1_30);
      acc.days_31_60 += Number(row.days_31_60);
      acc.days_61_90 += Number(row.days_61_90);
      acc.days_over_90 += Number(row.days_over_90);
      return acc;
    },
    { total_due: 0, current_bucket: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, days_over_90: 0 }
  );
  Object.keys(totals).forEach((k) => { totals[k] = round2(totals[k]); });

  return { items: r.rows, totals };
}

// ═══════════════════════════════════════════════════════════════
// 4) أرباح وخسائر مراكز التكلفة
// ═══════════════════════════════════════════════════════════════
async function costCentersPnl(companyId, { center_type } = {}, client = pool) {
  const params = [companyId];
  let extra = '';
  if (center_type) {
    params.push(center_type);
    extra = `AND center_type = $2`;
  }

  const r = await client.query(
    `SELECT * FROM v_cost_center_pnl WHERE company_id = $1 ${extra} ORDER BY code ASC`,
    params
  );
  return r.rows;
}

// ═══════════════════════════════════════════════════════════════
// 5) انحرافات تكلفة التصنيع
// ═══════════════════════════════════════════════════════════════
async function manufacturingVariance(companyId, { status, date_from, date_to } = {}, client = pool) {
  const params = [companyId];
  const conds = ['company_id = $1'];

  if (status) {
    params.push(status);
    conds.push(`status = $${params.length}`);
  }
  if (date_from) {
    params.push(date_from);
    conds.push(`order_date >= $${params.length}`);
  }
  if (date_to) {
    params.push(date_to);
    conds.push(`order_date <= $${params.length}`);
  }

  const r = await client.query(
    `SELECT * FROM v_manufacturing_cost_variance WHERE ${conds.join(' AND ')} ORDER BY order_date DESC`,
    params
  );
  return r.rows;
}

// ═══════════════════════════════════════════════════════════════
// 6) ملخص المشاريع
// ═══════════════════════════════════════════════════════════════
async function projectsSummary(companyId, { status, customer_id } = {}, client = pool) {
  const params = [companyId];
  const conds = ['company_id = $1'];

  if (status) {
    params.push(status);
    conds.push(`status = $${params.length}`);
  }
  if (customer_id) {
    params.push(customer_id);
    conds.push(`customer_id = $${params.length}`);
  }

  const r = await client.query(
    `SELECT * FROM v_project_financial_summary WHERE ${conds.join(' AND ')} ORDER BY project_number DESC`,
    params
  );
  return r.rows;
}

// ═══════════════════════════════════════════════════════════════
// 7) ربحية عقود الخدمة
// ═══════════════════════════════════════════════════════════════
async function serviceContractsProfitability(companyId, { status, customer_id } = {}, client = pool) {
  const params = [companyId];
  const conds = ['company_id = $1'];

  if (status) {
    params.push(status);
    conds.push(`status = $${params.length}`);
  }
  if (customer_id) {
    params.push(customer_id);
    conds.push(`customer_id = $${params.length}`);
  }

  const r = await client.query(
    `SELECT * FROM v_service_contract_profitability WHERE ${conds.join(' AND ')} ORDER BY start_date DESC`,
    params
  );
  return r.rows;
}

// ═══════════════════════════════════════════════════════════════
// 8) تقييم المخزون
// ═══════════════════════════════════════════════════════════════
async function inventoryValuation(companyId, { warehouse_id, item_type, expiring_within_days } = {}, client = pool) {
  const params = [companyId];
  const conds = ['company_id = $1'];

  if (warehouse_id) {
    params.push(warehouse_id);
    conds.push(`warehouse_id = $${params.length}`);
  }
  if (item_type) {
    params.push(item_type);
    conds.push(`item_type = $${params.length}`);
  }
  if (expiring_within_days !== undefined) {
    params.push(Number(expiring_within_days));
    conds.push(`days_to_expiry IS NOT NULL AND days_to_expiry <= $${params.length}`);
  }

  const r = await client.query(
    `SELECT * FROM v_inventory_valuation WHERE ${conds.join(' AND ')} ORDER BY warehouse_name, product_name`,
    params
  );

  const totals = {
    total_value: round2(r.rows.reduce((s, x) => s + Number(x.total_value), 0)),
    total_quantity: round2(r.rows.reduce((s, x) => s + Number(x.quantity), 0)),
    batches_count: new Set(r.rows.map((x) => x.batch_id)).size,
  };
  return { rows: r.rows, totals };
}

// ═══════════════════════════════════════════════════════════════
// 9) مؤشرات الأداء التنفيذية
// ═══════════════════════════════════════════════════════════════
async function executiveKpi(companyId, client = pool) {
  const r = await client.query(
    `SELECT * FROM v_company_executive_kpi WHERE company_id = $1`,
    [companyId]
  );
  return r.rows[0] || null;
}


module.exports = {
  getExecutiveKpis: executiveKpi,
  getTrialBalance: trialBalance,
  getIncomeStatement: incomeStatement,
  getAgingReport: agingReport,
  getCostCentersPnl: costCentersPnl,
  getInventoryValuation: inventoryValuation,
  getManufacturingCostVariance: manufacturingVariance,
  getProjectsProfitability: projectsSummary,
  getServicesProfitability: serviceContractsProfitability,
};
