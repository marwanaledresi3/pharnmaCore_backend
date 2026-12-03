// services/crm/opportunityService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const SalesOpportunity = require('../../models/SalesOpportunity');
const OpportunityStage = require('../../models/OpportunityStage');
const NumberingService = require('../numberingService');
const { setTenantContext } = require('../treasury/treasuryHelper');

async function runInTx(companyId, userId, exec) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    const result = await exec(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (e) {}
    throw err;
  } finally {
    client.release();
  }
}

async function ensureCrmModuleEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1, 'crm') AS enabled`,
    [companyId]
  );
  if (!rows[0]?.enabled) {
    throw new ApiError(403, 'وحدة CRM غير مفعلة لهذه الشركة');
  }
}

async function list(companyId, filters = {}) {
  return SalesOpportunity.list(companyId, filters);
}

async function getById(companyId, id) {
  const opp = await SalesOpportunity.findById(companyId, id);
  if (!opp) throw new ApiError(404, 'الفرصة البيعية غير موجودة');
  return opp;
}

async function create(companyId, userId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    if (!String(payload.opportunity_name || '').trim()) {
      throw new ApiError(400, 'اسم الفرصة (opportunity_name) مطلوب');
    }

    if (!payload.lead_id && !payload.customer_id) {
      throw new ApiError(400, 'يجب ربط الفرصة بـ Lead أو Customer');
    }

    // تحديد المرحلة
    let stageId = payload.stage_id;
    if (!stageId) {
      const defaultStage = await OpportunityStage.getDefaultStage(companyId, client);
      if (!defaultStage) {
        throw new ApiError(400, 'لا توجد مراحل Pipeline معرفة لهذه الشركة');
      }
      stageId = defaultStage.id;
    } else {
      const stage = await OpportunityStage.findById(companyId, stageId, client);
      if (!stage) throw new ApiError(400, 'المرحلة غير موجودة');
    }

    // تحديد العملة
    let currencyId = payload.currency_id;
    if (!currencyId) {
      const { rows } = await client.query(
        `SELECT currency_id FROM companies WHERE id = $1`,
        [companyId]
      );
      currencyId = rows[0]?.currency_id;
    }
    if (!currencyId) {
      throw new ApiError(400, 'العملة (currency_id) مطلوبة');
    }

    const oppNumber = payload.opportunity_number
      ? String(payload.opportunity_number).trim()
      : await NumberingService.next(client, companyId, 'opportunity', {
          prefix: 'OPP-',
          pad: 5,
        });

    return SalesOpportunity.create(
      companyId,
      {
        opportunity_number: oppNumber,
        opportunity_name: String(payload.opportunity_name).trim(),
        lead_id: payload.lead_id || null,
        customer_id: payload.customer_id || null,
        stage_id: stageId,
        expected_revenue: payload.expected_revenue || 0,
        currency_id: currencyId,
        exchange_rate: payload.exchange_rate || 1,
        probability_percentage: payload.probability_percentage ?? 50,
        expected_close_date: payload.expected_close_date || null,
        description: payload.description || null,
        deal_type: payload.deal_type || null,
        status: payload.status || 'open',
        assigned_to: payload.assigned_to || userId,
        created_by: userId,
      },
      client
    );
  });
}

async function update(companyId, userId, id, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    const existing = await SalesOpportunity.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'الفرصة البيعية غير موجودة');

    if (['won', 'lost', 'abandoned'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن تعديل فرصة في حالة (${existing.status})`);
    }

    if (payload.stage_id) {
      const stage = await OpportunityStage.findById(companyId, payload.stage_id, client);
      if (!stage) throw new ApiError(400, 'المرحلة غير موجودة');

      // إذا كانت المرحلة won/lost، نحدث الحالة تلقائياً
      if (stage.is_won_stage) payload.status = 'won';
      if (stage.is_lost_stage) payload.status = 'lost';
      payload.probability_percentage = stage.probability_percentage;
    }

    return SalesOpportunity.update(companyId, id, payload, client);
  });
}

async function remove(companyId, userId, id) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    const existing = await SalesOpportunity.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'الفرصة البيعية غير موجودة');

    if (existing.converted_to_sales_order_id) {
      throw new ApiError(400, 'لا يمكن حذف فرصة تم تحويلها إلى أمر بيع');
    }

    return SalesOpportunity.remove(companyId, id, client);
  });
}

async function listStages(companyId) {
  return OpportunityStage.list(companyId);
}

module.exports = {
  list,
  getById,
  create,
  update,
  remove,
  listStages,
};