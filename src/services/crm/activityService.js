// services/crm/activityService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const CrmActivity = require('../../models/CrmActivity');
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
  return CrmActivity.list(companyId, filters);
}

async function create(companyId, userId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    if (!payload.activity_type || !CrmActivity.VALID_ACTIVITY_TYPES.includes(payload.activity_type)) {
      throw new ApiError(400, 'نوع النشاط غير صالح');
    }

    if (!payload.activity_date) {
      throw new ApiError(400, 'تاريخ النشاط (activity_date) مطلوب');
    }

    if (!payload.subject || !String(payload.subject).trim()) {
      throw new ApiError(400, 'عنوان النشاط (subject) مطلوب');
    }

    if (!payload.lead_id && !payload.opportunity_id && !payload.customer_id) {
      throw new ApiError(400, 'يجب ربط النشاط بـ Lead أو Opportunity أو Customer');
    }

    return CrmActivity.create(
      companyId,
      {
        activity_type: payload.activity_type,
        activity_date: payload.activity_date,
        duration_minutes: payload.duration_minutes || null,
        lead_id: payload.lead_id || null,
        opportunity_id: payload.opportunity_id || null,
        customer_id: payload.customer_id || null,
        subject: String(payload.subject).trim(),
        description: payload.description || null,
        location: payload.location || null,
        status: payload.status || 'scheduled',
        outcome: payload.outcome || null,
        notes: payload.notes || null,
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

    if (payload.activity_type && !CrmActivity.VALID_ACTIVITY_TYPES.includes(payload.activity_type)) {
      throw new ApiError(400, 'نوع النشاط غير صالح');
    }

    if (payload.status && !CrmActivity.VALID_ACTIVITY_STATUSES.includes(payload.status)) {
      throw new ApiError(400, 'حالة النشاط غير صالحة');
    }

    return CrmActivity.update(companyId, id, payload, client);
  });
}

module.exports = {
  list,
  create,
  update,
};