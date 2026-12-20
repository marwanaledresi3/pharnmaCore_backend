// services/purchaseOrder/helpers/journal.js
const JournalEntry = require('../../../models/JournalEntry');
const ApiError = require('../../../errors/ApiError');
const { getBuyerAccounts, getSupplierAccounts } = require('./accounts');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function assertBalanced(lines, context) {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new ApiError(500, `Journal entry must have at least 2 lines (${context})`);
  }

  let totalDebit = 0;
  let totalCredit = 0;

  for (const l of lines) {
    if (!l?.account_id) {
      throw new ApiError(500, `Missing account_id in journal line (${context})`);
    }
    const d = Number(l.debit || 0);
    const c = Number(l.credit || 0);
    if (!Number.isFinite(d) || !Number.isFinite(c) || d < 0 || c < 0) {
      throw new ApiError(500, `Debit/credit must be >= 0 (${context})`);
    }
    if (d > 0 && c > 0) {
      throw new ApiError(500, `Line cannot have both debit and credit (${context})`);
    }
    if (d === 0 && c === 0) {
      throw new ApiError(500, `Line must have debit OR credit > 0 (${context})`);
    }
    totalDebit += d;
    totalCredit += c;
  }

  totalDebit = round2(totalDebit);
  totalCredit = round2(totalCredit);

  if (Math.abs(totalDebit - totalCredit) > 0.005) {
    throw new ApiError(
      500,
      `Journal entry is not balanced (${context}): debit=${totalDebit}, credit=${totalCredit}`
    );
  }
}

function extractOrderAmounts(order) {
  const rate = Number(order.exchange_rate) > 0 ? Number(order.exchange_rate) : 1;
  const total = Number(order.total);
  const taxTotal = Number(order.tax_total ?? 0);

  if (!Number.isFinite(total) || total < 0) throw new ApiError(500, `Invalid order.total: ${order.total}`);
  if (!Number.isFinite(taxTotal) || taxTotal < 0) throw new ApiError(500, `Invalid order.tax_total: ${order.tax_total}`);

  const totalBase = round2(total * rate);
  const taxBase = round2(taxTotal * rate);
  const netBase = round2(totalBase - taxBase);

  if (netBase < 0) {
    throw new ApiError(500, `Invalid order amounts: netBase=${netBase} (total=${total}, tax=${taxTotal})`);
  }

  return { rate, totalBase, taxBase, netBase };
}

function resolveOrderCostCenterId(order) {
  if (Array.isArray(order?.items) && order.items.length > 0) {
    const itemCcIds = [...new Set(order.items.map((i) => i.cost_center_id).filter(Boolean))];
    if (itemCcIds.length === 1) return itemCcIds[0];
  }
  return (
    order?.project_cost_center_id ||
    order?.default_cost_center_id ||
    order?.cost_center_id ||
    null
  );
}

async function resolveProjectCostCenterId(client, companyId, projectId) {
  if (!projectId) return null;
  const res = await client.query(
    `SELECT cost_center_id FROM projects WHERE id = $1 AND company_id = $2 LIMIT 1`,
    [projectId, companyId]
  );
  return res.rows[0]?.cost_center_id || null;
}

async function assertPeriodOpen(client, companyId, entryDate) {
  if (!entryDate) return;
  const res = await client.query(
    `SELECT id, name, status
     FROM accounting_periods
     WHERE company_id = $1 AND $2::date BETWEEN start_date AND end_date
     LIMIT 1`,
    [companyId, entryDate]
  );
  const period = res.rows[0];
  if (period && ['locked', 'closed'].includes(period.status)) {
    throw new ApiError(
      400,
      `Cannot post journal entry into ${period.status} accounting period (${period.name})`
    );
  }
}

async function createBuyerJournalEntry(client, { order, companyId, userId }) {
  const accounts = await getBuyerAccounts(client, companyId);
  const { rate, totalBase, taxBase, netBase } = extractOrderAmounts(order);

  let costCenterId = resolveOrderCostCenterId(order);
  if (!costCenterId && order?.project_id) {
    costCenterId = await resolveProjectCostCenterId(client, companyId, order.project_id);
  }

  await assertPeriodOpen(client, companyId, order.order_date);

  const lines = [
    {
      account_id: accounts.INVENTORY,
      cost_center_id: costCenterId,
      debit: netBase,
      credit: 0,
      description: 'استلام مخزون',
    },
  ];

  if (taxBase > 0) {
    lines.push({
      account_id: accounts.VAT_INPUT,
      cost_center_id: costCenterId,
      debit: taxBase,
      credit: 0,
      description: 'ضريبة مدخلات',
    });
  }

  lines.push({
    account_id: accounts.ACCOUNTS_PAYABLE,
    cost_center_id: null,
    debit: 0,
    credit: totalBase,
    description: `أمر شراء ${order.order_number} [rate=${rate}]`,
  });

  assertBalanced(lines, `buyer:${order.order_number}`);

  const entry = await JournalEntry.create(client, companyId, {
    entry_date: order.order_date,
    description: `قيد أمر شراء ${order.order_number}`,
    source_type: 'purchase',
    source_id: order.id,
    project_id: order.project_id || null,
    created_by: userId,
    lines,
  });

  await JournalEntry.post(client, companyId, entry.id, userId);
  return entry.id;
}

async function createSupplierJournalEntries(client, { order, salesInvoice, inventory, userId }) {
  const accounts = await getSupplierAccounts(client, order.supplier_company_id);
  const { rate, totalBase, taxBase, netBase } = extractOrderAmounts(order);

  const costCenterId = resolveOrderCostCenterId(order);
  await assertPeriodOpen(client, order.supplier_company_id, order.order_date);

  const salesLines = [
    {
      account_id: accounts.ACCOUNTS_RECEIVABLE,
      cost_center_id: null,
      debit: totalBase,
      credit: 0,
      description: `ذمم مدينة — فاتورة ${salesInvoice.invoice_number}`,
    },
    {
      account_id: accounts.SALES_REVENUE,
      cost_center_id: costCenterId,
      debit: 0,
      credit: netBase,
      description: 'إيرادات مبيعات',
    },
  ];

  if (taxBase > 0) {
    salesLines.push({
      account_id: accounts.VAT_OUTPUT,
      cost_center_id: costCenterId,
      debit: 0,
      credit: taxBase,
      description: 'ضريبة مخرجات',
    });
  }

  assertBalanced(salesLines, `supplier-sales:${order.order_number}`);

  const salesEntry = await JournalEntry.create(client, order.supplier_company_id, {
    entry_date: order.order_date,
    description: `فاتورة مبيعات ${salesInvoice.invoice_number} (أمر شراء ${order.order_number})`,
    source_type: 'sales_invoice',
    source_id: salesInvoice.id,
    created_by: userId,
    lines: salesLines,
  });

  await JournalEntry.post(client, order.supplier_company_id, salesEntry.id, userId);
  await client.query(`UPDATE invoices SET journal_entry_id = $1 WHERE id = $2`, [
    salesEntry.id,
    salesInvoice.id,
  ]);

  const cogsBase = round2(Number(inventory?.totalCost || 0) * rate);
  let cogsEntryId = null;

  if (cogsBase > 0) {
    const cogsLines = [
      {
        account_id: accounts.COGS,
        cost_center_id: costCenterId,
        debit: cogsBase,
        credit: 0,
        description: 'تكلفة مبيعات',
      },
      {
        account_id: accounts.INVENTORY,
        cost_center_id: costCenterId,
        debit: 0,
        credit: cogsBase,
        description: 'خروج مخزون',
      },
    ];

    assertBalanced(cogsLines, `supplier-cogs:${order.order_number}`);

    const cogsEntry = await JournalEntry.create(client, order.supplier_company_id, {
      entry_date: order.order_date,
      description: `تكلفة مبيعات ${salesInvoice.invoice_number}`,
      source_type: 'sale_cogs',
      source_id: salesInvoice.id,
      created_by: userId,
      lines: cogsLines,
    });

    await JournalEntry.post(client, order.supplier_company_id, cogsEntry.id, userId);
    cogsEntryId = cogsEntry.id;
  }

  return {
    sales_entry_id: salesEntry.id,
    cogs_entry_id: cogsEntryId,
    cogs_total_base: cogsBase,
  };
}

module.exports = {
  createBuyerJournalEntry,
  createSupplierJournalEntries,
  extractOrderAmounts,
  assertBalanced,
};