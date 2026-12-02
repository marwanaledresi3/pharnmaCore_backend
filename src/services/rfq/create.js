// services/rfq/create.js
const ApiError = require('../../errors/ApiError');
const Rfq = require('../../models/Rfq');
const RfqItem = require('../../models/RfqItem');
const NumberingService = require('../numberingService');
const { withTenantTx } = require('../treasury/treasuryHelper');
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

    if (!payload.currency_id) throw new ApiError(400, 'currency_id مطلوب');
    if (!payload.title || !String(payload.title).trim()) {
      throw new ApiError(400, 'title مطلوب');
    }

    const cur = await client.query(
      `SELECT id FROM currencies WHERE id = $1 LIMIT 1`,
      [payload.currency_id]
    );
    if (!cur.rowCount) throw new ApiError(400, 'العملة غير موجودة');

    // تحقق مراجع
    const refChecks = [
      ['branches',     payload.branch_id,     'الفرع'],
      ['warehouses',   payload.warehouse_id,  'المستودع'],
      ['cost_centers', payload.cost_center_id,'مركز التكلفة'],
      ['projects',     payload.project_id,    'المشروع'],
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

    if (payload.purchase_request_id) {
      const pr = await client.query(
        `SELECT id, status FROM purchase_requests
          WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [payload.purchase_request_id, companyId]
      );
      if (!pr.rowCount) throw new ApiError(400, 'طلب الشراء غير موجود');
      const prStatus = pr.rows[0].status;
      if (!['approved', 'rfq_created', 'partially_ordered'].includes(prStatus)) {
        throw new ApiError(400, `لا يمكن إنشاء RFQ من طلب شراء في حالة "${prStatus}"`);
      }
    }

    const prepared = await prepareItems(client, companyId, payload.items);

    const rfqNumber = await NumberingService.next(client, companyId, 'rfq', {
      prefix: 'RFQ-',
      pad: 4,
    });

    const rfq = await Rfq.createHeader(companyId, {
      rfq_number: rfqNumber,
      rfq_date: payload.rfq_date || new Date().toISOString().slice(0, 10),
      submission_deadline: payload.submission_deadline || null,
      purchase_request_id: payload.purchase_request_id || null,
      branch_id: payload.branch_id || null,
      warehouse_id: payload.warehouse_id || null,
      cost_center_id: payload.cost_center_id || null,
      project_id: payload.project_id || null,
      currency_id: payload.currency_id,
      title: String(payload.title).trim(),
      terms: payload.terms || null,
      notes: payload.notes || null,
      status: 'draft',
      created_by: userId,
    }, client);

    await RfqItem.insertMany(companyId, rfq.id, prepared, client);

    return Rfq.findById(companyId, rfq.id, client);
  });
}

module.exports = create;