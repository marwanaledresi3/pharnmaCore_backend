// services/salesQuotation/create.js
const ApiError = require('../../errors/ApiError');
const SalesQuotation = require('../../models/SalesQuotation');
const SalesQuotationItem = require('../../models/SalesQuotationItem');
const NumberingService = require('../numberingService');
const { withTenantTx } = require('../treasury/treasuryHelper');
const { prepareItems } = require('./helpers/items');
const { computeTotals } = require('./helpers/totals');

async function ensureModuleEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1, 'sales') AS enabled`,
    [companyId]
  );
  if (rows.length && rows[0]?.enabled === false) {
    throw new ApiError(403, 'وحدة المبيعات غير مفعلة لهذه الشركة');
  }
}

async function create(companyId, userId, payload) {
  return withTenantTx(companyId, userId, async (client) => {
    await ensureModuleEnabled(client, companyId);

    if (!payload.currency_id) throw new ApiError(400, 'currency_id مطلوب');
    if (!payload.valid_until) throw new ApiError(400, 'valid_until مطلوب');

    const hasCustomer = !!payload.customer_id;
    const hasProspect = payload.prospect_name && String(payload.prospect_name).trim();
    if (!hasCustomer && !hasProspect) {
      throw new ApiError(400, 'يجب تحديد customer_id أو prospect_name');
    }

    const cur = await client.query(
      `SELECT id FROM currencies WHERE id = $1 LIMIT 1`,
      [payload.currency_id]
    );
    if (!cur.rowCount) throw new ApiError(400, 'العملة غير موجودة');

    if (payload.customer_id) {
      const c = await client.query(
        `SELECT id FROM customers WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [payload.customer_id, companyId]
      );
      if (!c.rowCount) throw new ApiError(400, 'العميل غير موجود في هذه الشركة');
    }

    const refChecks = [
      ['branches',     payload.branch_id,                'الفرع'],
      ['warehouses',   payload.warehouse_id,             'المستودع'],
      ['cost_centers', payload.cost_center_id,           'مركز التكلفة'],
      ['projects',     payload.project_id,               'المشروع'],
      ['employees',    payload.salesperson_employee_id,  'مندوب المبيعات'],
    ];
    for (const [table, rid, label] of refChecks) {
      if (rid) {
        const r = await client.query(
          `SELECT id FROM ${table} WHERE id = $1 AND company_id = $2 LIMIT 1`,
          [rid, companyId]
        );
        if (!r.rowCount) throw new ApiError(400, `${label} غير موجود في هذه الشركة`);
      }
    }

    // المراجعة
    let revisionNo = 1;
    if (payload.parent_quotation_id) {
      const parent = await client.query(
        `SELECT id, revision_no FROM sales_quotations
          WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [payload.parent_quotation_id, companyId]
      );
      if (!parent.rowCount) throw new ApiError(400, 'عرض السعر الأصلي غير موجود');
      revisionNo = Number(parent.rows[0].revision_no || 1) + 1;
    }

    const prepared = await prepareItems(client, companyId, payload.items);
    const { items: computedItems, totals } = computeTotals(
      prepared,
      payload.discount_amount || 0
    );

    const quotationNumber = await NumberingService.next(client, companyId, 'sales_quotation', {
      prefix: 'QT-',
      pad: 4,
    });

    const sq = await SalesQuotation.createHeader(companyId, {
      quotation_number: quotationNumber,
      revision_no: revisionNo,
      parent_quotation_id: payload.parent_quotation_id || null,
      quotation_date: payload.quotation_date || new Date().toISOString().slice(0, 10),
      valid_until: payload.valid_until,
      customer_id: payload.customer_id || null,
      prospect_name: payload.prospect_name || null,
      prospect_phone: payload.prospect_phone || null,
      prospect_email: payload.prospect_email || null,
      warehouse_id: payload.warehouse_id || null,
      branch_id: payload.branch_id || null,
      cost_center_id: payload.cost_center_id || null,
      project_id: payload.project_id || null,
      salesperson_employee_id: payload.salesperson_employee_id || null,
      currency_id: payload.currency_id,
      exchange_rate: Number(payload.exchange_rate ?? 1),
      subtotal: totals.subtotal,
      discount_rate: totals.discount_rate,
      discount_amount: totals.discount_amount,
      tax_total: totals.tax_total,
      total: totals.total,
      payment_terms_days: Number(payload.payment_terms_days ?? 0),
      terms_and_conditions: payload.terms_and_conditions || null,
      notes: payload.notes || null,
      status: 'draft',
      created_by: userId,
    }, client);

    // إدراج البنود مع الحقول المحسوبة
    const itemsForInsert = computedItems.map((it) => ({
      ...it,
    }));
    await SalesQuotationItem.insertMany(companyId, sq.id, itemsForInsert, client);

    return SalesQuotation.findById(companyId, sq.id, client);
  });
}

module.exports = create;