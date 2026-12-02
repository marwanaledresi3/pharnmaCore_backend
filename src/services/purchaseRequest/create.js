// services/purchaseRequest/create.js
const ApiError = require('../../errors/ApiError');
const PurchaseRequest = require('../../models/PurchaseRequest');
const PurchaseRequestItem = require('../../models/PurchaseRequestItem');
const NumberingService = require('../numberingService');
const { withTenantTx, round2 } = require('../treasury/treasuryHelper');
const { prepareItems } = require('./helpers/items');

async function ensureModuleEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1, 'purchasing') AS enabled`,
    [companyId]
  );
  if (rows.length && rows[0]?.enabled === false) {
    throw new ApiError(403, 'وحدة المشتريات غير مفعلة لهذه الشركة');
  }
}

async function create(companyId, userId, payload) {
  return withTenantTx(companyId, userId, async (client) => {
    await ensureModuleEnabled(client, companyId);

    if (!payload.currency_id) {
      throw new ApiError(400, 'currency_id مطلوب');
    }

    const cur = await client.query(
      `SELECT id FROM currencies WHERE id = $1 LIMIT 1`,
      [payload.currency_id]
    );
    if (!cur.rowCount) throw new ApiError(400, 'العملة غير موجودة');

    // التحقق من المراجع
    const refChecks = [
      ['branches',        payload.branch_id,       'الفرع'],
      ['departments',     payload.department_id,   'القسم'],
      ['warehouses',      payload.warehouse_id,    'المستودع'],
      ['cost_centers',    payload.cost_center_id,  'مركز التكلفة'],
      ['projects',        payload.project_id,      'المشروع'],
    ];
    for (const [table, id, label] of refChecks) {
      if (id) {
        const r = await client.query(
          `SELECT id FROM ${table} WHERE id = $1 AND company_id = $2 LIMIT 1`,
          [id, companyId]
        );
        if (!r.rowCount) throw new ApiError(400, `${label} غير موجود في هذه الشركة`);
      }
    }

    // تجهيز البنود
    const { prepared, total } = await prepareItems(client, companyId, payload.items);

    // رقم الطلب
    const requestNumber = await NumberingService.next(client, companyId, 'purchase_request', {
      prefix: 'PR-',
      pad: 4,
    });

    // إنشاء الرأس
    const pr = await PurchaseRequest.createHeader(companyId, {
      request_number: requestNumber,
      request_date: payload.request_date || new Date().toISOString().slice(0, 10),
      required_date: payload.required_date || null,
      branch_id: payload.branch_id || null,
      department_id: payload.department_id || null,
      warehouse_id: payload.warehouse_id || null,
      cost_center_id: payload.cost_center_id || null,
      project_id: payload.project_id || null,
      requested_by: userId,
      priority: payload.priority || 'normal',
      estimated_total: round2(total),
      currency_id: payload.currency_id,
      purpose: payload.purpose || null,
      notes: payload.notes || null,
      status: 'draft',
    }, client);

    // إدراج البنود
    await PurchaseRequestItem.insertMany(companyId, pr.id, prepared, client);

    // مزامنة estimated_total من البنود (سيعمل أيضًا trigger trg_pri_sync_pr_total، لكن للأمان)
    await PurchaseRequest.recalcEstimatedTotal(companyId, pr.id, client);

    return PurchaseRequest.findById(companyId, pr.id, client);
  });
}

module.exports = create;