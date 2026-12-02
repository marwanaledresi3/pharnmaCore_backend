// services/salesQuotation/update.js
const ApiError = require('../../errors/ApiError');
const SalesQuotation = require('../../models/SalesQuotation');
const SalesQuotationItem = require('../../models/SalesQuotationItem');
const { withTenantTx } = require('../treasury/treasuryHelper');
const { prepareItems } = require('./helpers/items');
const { computeTotals } = require('./helpers/totals');

async function update(companyId, userId, id, payload) {
  return withTenantTx(companyId, userId, async (client) => {
    const sq = await SalesQuotation.lockById(companyId, id, client);
    if (!sq) throw new ApiError(404, 'عرض السعر غير موجود');
    if (!['draft', 'returned_for_edit'].includes(sq.status)) {
      throw new ApiError(400, `لا يمكن تعديل عرض السعر في حالة "${sq.status}"`);
    }

    // التحقق من العميل/الاحتمالي
    if (payload.customer_id !== undefined) {
      if (payload.customer_id) {
        const c = await client.query(
          `SELECT id FROM customers WHERE id = $1 AND company_id = $2 LIMIT 1`,
          [payload.customer_id, companyId]
        );
        if (!c.rowCount) throw new ApiError(400, 'العميل غير موجود');
      }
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

    if (payload.currency_id) {
      const c = await client.query(`SELECT id FROM currencies WHERE id = $1`, [payload.currency_id]);
      if (!c.rowCount) throw new ApiError(400, 'العملة غير موجودة');
    }

    await SalesQuotation.updateHeader(companyId, id, {
      quotation_date: payload.quotation_date,
      valid_until: payload.valid_until,
      customer_id: payload.customer_id,
      prospect_name: payload.prospect_name,
      prospect_phone: payload.prospect_phone,
      prospect_email: payload.prospect_email,
      warehouse_id: payload.warehouse_id,
      branch_id: payload.branch_id,
      cost_center_id: payload.cost_center_id,
      project_id: payload.project_id,
      salesperson_employee_id: payload.salesperson_employee_id,
      currency_id: payload.currency_id,
      exchange_rate: payload.exchange_rate,
      payment_terms_days: payload.payment_terms_days,
      terms_and_conditions: payload.terms_and_conditions,
      notes: payload.notes,
    }, client);

    if (Array.isArray(payload.items) && payload.items.length > 0) {
      const prepared = await prepareItems(client, companyId, payload.items);
      const { items: computed, totals } = computeTotals(prepared, payload.discount_amount || 0);
      await SalesQuotationItem.deleteByQuotation(companyId, id, client);
      await SalesQuotationItem.insertMany(companyId, id, computed, client);
      await SalesQuotation.updateTotals(companyId, id, totals, client);
    } else if (payload.discount_amount !== undefined) {
      // إعادة حساب الإجماليات بسبب تغيير خصم الرأس
      const existing = await SalesQuotationItem.findByQuotation(companyId, id, client);
      const { items: computed, totals } = computeTotals(existing, payload.discount_amount || 0);
      // إعادة كتابة البنود المحسوبة (لأن net_unit_price/tax_amount قد تتغير فقط لو تغيّر الخصم)
      await SalesQuotationItem.deleteByQuotation(companyId, id, client);
      await SalesQuotationItem.insertMany(companyId, id, computed, client);
      await SalesQuotation.updateTotals(companyId, id, totals, client);
    }

    return SalesQuotation.findById(companyId, id, client);
  });
}

module.exports = update;