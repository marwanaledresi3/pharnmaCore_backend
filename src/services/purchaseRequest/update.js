// services/purchaseRequest/update.js
const ApiError = require('../../errors/ApiError');
const PurchaseRequest = require('../../models/PurchaseRequest');
const PurchaseRequestItem = require('../../models/PurchaseRequestItem');
const { withTenantTx, round2 } = require('../treasury/treasuryHelper');
const { prepareItems } = require('./helpers/items');

async function update(companyId, userId, id, payload) {
  return withTenantTx(companyId, userId, async (client) => {
    const pr = await PurchaseRequest.lockById(companyId, id, client);
    if (!pr) throw new ApiError(404, 'طلب الشراء غير موجود');
    if (!['draft', 'returned_for_edit'].includes(pr.status)) {
      throw new ApiError(400, `لا يمكن تعديل طلب الشراء في حالة "${pr.status}"`);
    }

    // التحقق من المراجع إن وُجدت
    const refChecks = [
      ['branches',     payload.branch_id,      'الفرع'],
      ['departments',  payload.department_id,  'القسم'],
      ['warehouses',   payload.warehouse_id,   'المستودع'],
      ['cost_centers', payload.cost_center_id, 'مركز التكلفة'],
      ['projects',     payload.project_id,     'المشروع'],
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
      const cur = await client.query(
        `SELECT id FROM currencies WHERE id = $1 LIMIT 1`,
        [payload.currency_id]
      );
      if (!cur.rowCount) throw new ApiError(400, 'العملة غير موجودة');
    }

    // تحديث الرأس
    await PurchaseRequest.updateHeader(companyId, id, {
      request_date: payload.request_date,
      required_date: payload.required_date,
      branch_id: payload.branch_id,
      department_id: payload.department_id,
      warehouse_id: payload.warehouse_id,
      cost_center_id: payload.cost_center_id,
      project_id: payload.project_id,
      priority: payload.priority,
      currency_id: payload.currency_id,
      purpose: payload.purpose,
      notes: payload.notes,
    }, client);

    // استبدال البنود إن أُرسلت
    if (Array.isArray(payload.items) && payload.items.length > 0) {
      const { prepared } = await prepareItems(client, companyId, payload.items);
      await PurchaseRequestItem.deleteByPr(companyId, id, client);
      await PurchaseRequestItem.insertMany(companyId, id, prepared, client);
      await PurchaseRequest.recalcEstimatedTotal(companyId, id, client);
    }

    return PurchaseRequest.findById(companyId, id, client);
  });
}

module.exports = update;