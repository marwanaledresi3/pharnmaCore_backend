// services/crm/leadService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const Lead = require('../../models/Lead');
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
  return Lead.list(companyId, filters);
}

async function getById(companyId, id) {
  const lead = await Lead.findById(companyId, id);
  if (!lead) throw new ApiError(404, 'العميل المحتمل غير موجود');
  return lead;
}

async function create(companyId, userId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    let firstName = String(payload.first_name || '').trim();
    let lastName  = payload.last_name ? String(payload.last_name).trim() : null;
    if (!firstName && payload.full_name) {
      const parts = String(payload.full_name).trim().split(/\s+/);
      firstName = parts.shift() || '';
      lastName  = parts.length ? parts.join(' ') : null;
    }
    if (!firstName) throw new ApiError(400, 'الاسم الأول (first_name) مطلوب');

    const leadSource = payload.lead_source || 'website';
    if (!Lead.VALID_LEAD_SOURCES.includes(leadSource)) {
      throw new ApiError(400, `مصدر Lead غير صالح: ${leadSource}`);
    }

    const priority = payload.priority || 'medium';
    if (!Lead.VALID_PRIORITIES.includes(priority)) {
      throw new ApiError(400, `أولوية Lead غير صالحة: ${priority}`);
    }

    const leadNumber = payload.lead_number
      ? String(payload.lead_number).trim()
      : await NumberingService.next(client, companyId, 'lead', {
          prefix: 'LD-',
          pad: 5,
        });

    return Lead.create(
      companyId,
      {
        lead_number: leadNumber,
        lead_source: leadSource,
        lead_status: payload.lead_status || 'new',
        priority,
        first_name: String(payload.first_name).trim(),
        last_name: payload.last_name || null,
        company_name: payload.company_name || null,
        email: payload.email || null,
        phone: payload.phone || null,
        mobile: payload.mobile || null,
        address: payload.address || null,
        industry: payload.industry || null,
        company_size: payload.company_size || null,
        annual_revenue: payload.annual_revenue || null,
        website: payload.website || null,
        notes: payload.notes || null,
        assigned_to: payload.assigned_to || null,
        created_by: userId,
        lead_score: payload.lead_score || 0,
        next_follow_up_date: payload.next_follow_up_date || null,
      },
      client
    );
  });
}

async function update(companyId, userId, id, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    const existing = await Lead.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'العميل المحتمل غير موجود');

    if (existing.lead_status === 'converted') {
      throw new ApiError(400, 'لا يمكن تعديل Lead تم تحويله');
    }

    if (payload.lead_source && !Lead.VALID_LEAD_SOURCES.includes(payload.lead_source)) {
      throw new ApiError(400, `مصدر Lead غير صالح: ${payload.lead_source}`);
    }

    if (payload.priority && !Lead.VALID_PRIORITIES.includes(payload.priority)) {
      throw new ApiError(400, `أولوية Lead غير صالحة: ${payload.priority}`);
    }

    if (payload.lead_status && !Lead.VALID_LEAD_STATUSES.includes(payload.lead_status)) {
      throw new ApiError(400, `حالة Lead غير صالحة: ${payload.lead_status}`);
    }

    return Lead.update(companyId, id, payload, client);
  });
}

async function remove(companyId, userId, id) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    const existing = await Lead.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'العميل المحتمل غير موجود');

    if (existing.lead_status === 'converted') {
      throw new ApiError(400, 'لا يمكن حذف Lead تم تحويله');
    }

    return Lead.remove(companyId, id, client);
  });
}

async function convertToCustomer(companyId, userId, id) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    const lead = await Lead.lockById(companyId, id, client);
    if (!lead) throw new ApiError(404, 'العميل المحتمل غير موجود');

    if (lead.lead_status === 'converted') {
      throw new ApiError(400, 'العميل المحتمل تم تحويله مسبقاً');
    }

    // إنشاء Customer
    const { rows: customerRows } = await client.query(
      `INSERT INTO customers (company_id, name, email, phone, address, is_active)
       VALUES ($1, $2, $3, $4, $5, true)
       RETURNING id`,
      [
        companyId,
        lead.company_name || lead.full_name,
        lead.email,
        lead.phone || lead.mobile,
        lead.address,
      ]
    );

    const customerId = customerRows[0].id;

    // تحديث Lead
    await Lead.markConverted(companyId, id, customerId, userId, client);

    return { lead_id: id, customer_id: customerId };
  });
}

module.exports = {
  list,
  getById,
  create,
  update,
  remove,
  convertToCustomer,
};