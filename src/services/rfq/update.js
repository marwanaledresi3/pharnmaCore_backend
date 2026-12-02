// services/rfq/update.js
const ApiError = require('../../errors/ApiError');
const Rfq = require('../../models/Rfq');
const RfqItem = require('../../models/RfqItem');
const { withTenantTx } = require('../treasury/treasuryHelper');
const { prepareItems } = require('./helpers/items');

async function update(companyId, userId, id, payload) {
  return withTenantTx(companyId, userId, async (client) => {
    const rfq = await Rfq.lockById(companyId, id, client);
    if (!rfq) throw new ApiError(404, 'RFQ غير موجود');
    if (!['draft'].includes(rfq.status)) {
      throw new ApiError(400, `لا يمكن تعديل RFQ في حالة "${rfq.status}"`);
    }

    if (payload.currency_id) {
      const c = await client.query(`SELECT id FROM currencies WHERE id = $1`, [payload.currency_id]);
      if (!c.rowCount) throw new ApiError(400, 'العملة غير موجودة');
    }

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

    await Rfq.updateHeader(companyId, id, {
      rfq_date: payload.rfq_date,
      submission_deadline: payload.submission_deadline,
      branch_id: payload.branch_id,
      warehouse_id: payload.warehouse_id,
      cost_center_id: payload.cost_center_id,
      project_id: payload.project_id,
      currency_id: payload.currency_id,
      title: payload.title,
      terms: payload.terms,
      notes: payload.notes,
    }, client);

    if (Array.isArray(payload.items) && payload.items.length > 0) {
      const prepared = await prepareItems(client, companyId, payload.items);
      // تحقق: لا يوجد عروض مرتبطة (وإلا لا نسمح بحذف البنود)
      const quotes = await client.query(
        `SELECT 1 FROM rfq_quotes WHERE rfq_id = $1 AND company_id = $2 LIMIT 1`,
        [id, companyId]
      );
      if (quotes.rowCount) {
        throw new ApiError(400, 'لا يمكن تعديل البنود بعد بدء استلام عروض الموردين');
      }
      await RfqItem.deleteByRfq(companyId, id, client);
      await RfqItem.insertMany(companyId, id, prepared, client);
    }

    return Rfq.findById(companyId, id, client);
  });
}

module.exports = update;