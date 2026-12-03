// services/crm/leadService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const Lead = require('../../models/Lead');
const NumberingService = require('../numberingService');
const { setTenantContext } = require('../treasury/treasuryHelper');

// ═══════════════════════════════════════════════════════════════
// تحويل أخطاء PostgreSQL (كان مفقوداً → تسريب 500)
// ═══════════════════════════════════════════════════════════════
function mapPgError(err) {
  if (err instanceof ApiError) return err;
  if (err.code === '23505') return new ApiError(409, 'رقم العميل المحتمل موجود مسبقاً');
  if (err.code === '23503') return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  if (err.code === '23514') return new ApiError(400, 'إحدى القيم المدخلة تخالف قيود قاعدة البيانات');
  if (err.code === 'P0001') return new ApiError(400, err.message);
  return err;
}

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
    throw mapPgError(err);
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

async function getSetting(client, companyId, key, fallback) {
  const { rows } = await client.query(
    `SELECT value FROM settings WHERE company_id = $1 AND key = $2`,
    [companyId, key]
  );
  return rows.length ? rows[0].value : fallback;
}

const norm = (v) => {
  const s = v === undefined || v === null ? '' : String(v).trim();
  return s.length ? s : null;
};

// ═══════════════════════════════════════════════════════════════
// قراءة
// ═══════════════════════════════════════════════════════════════
async function list(companyId, filters = {}) {
  return Lead.list(companyId, filters);
}

async function getById(companyId, id) {
  const lead = await Lead.findById(companyId, id);
  if (!lead) throw new ApiError(404, 'العميل المحتمل غير موجود');
  return lead;
}

// ═══════════════════════════════════════════════════════════════
// إنشاء
// ═══════════════════════════════════════════════════════════════
async function create(companyId, userId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    // ✅ الإصلاح: full_name عمود GENERATED — نحسب first/last ثم نستخدمهما فعلياً
    let firstName = norm(payload.first_name);
    let lastName  = norm(payload.last_name);
    if (!firstName && payload.full_name) {
      const parts = String(payload.full_name).trim().split(/\s+/);
      firstName = parts.shift() || null;
      lastName  = parts.length ? parts.join(' ') : null;
    }
    if (!firstName) {
      throw new ApiError(400, 'الاسم الأول (first_name) أو الاسم الكامل (full_name) مطلوب');
    }

    const leadSource = payload.lead_source || 'website';
    if (!Lead.VALID_LEAD_SOURCES.includes(leadSource)) {
      throw new ApiError(400, `مصدر Lead غير صالح: ${leadSource}`);
    }

    const priority = payload.priority || 'medium';
    if (!Lead.VALID_PRIORITIES.includes(priority)) {
      throw new ApiError(400, `أولوية Lead غير صالحة: ${priority}`);
    }

    // ← كان مفقوداً: التحقق من الحالة عند الإنشاء
    const leadStatus = payload.lead_status || 'new';
    if (!Lead.VALID_LEAD_STATUSES.includes(leadStatus)) {
      throw new ApiError(400, `حالة Lead غير صالحة: ${leadStatus}`);
    }
    if (leadStatus === 'converted') {
      throw new ApiError(400, 'لا يمكن إنشاء Lead بحالة converted — استخدم زر التحويل');
    }

    const leadNumber = payload.lead_number
      ? String(payload.lead_number).trim()
      : await NumberingService.next(client, companyId, 'lead', { prefix: 'LD-', pad: 5 });

    return Lead.create(
      companyId,
      {
        lead_number: leadNumber,
        lead_source: leadSource,
        lead_status: leadStatus,
        priority,
        first_name: firstName,   // ✅ يستخدم القيمة المحسوبة
        last_name: lastName,     // ✅
        company_name: norm(payload.company_name),
        email: norm(payload.email),
        phone: norm(payload.phone),
        mobile: norm(payload.mobile),
        address: norm(payload.address),
        industry: norm(payload.industry),
        company_size: norm(payload.company_size),
        annual_revenue: payload.annual_revenue ?? null,
        website: norm(payload.website),
        notes: norm(payload.notes),
        assigned_to: payload.assigned_to || null,
        created_by: userId,
        lead_score: payload.lead_score ?? 0,
        next_follow_up_date: payload.next_follow_up_date || null,
      },
      client
    );
  });
}

// ═══════════════════════════════════════════════════════════════
// تحديث
// ═══════════════════════════════════════════════════════════════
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
    if (payload.lead_status) {
      if (!Lead.VALID_LEAD_STATUSES.includes(payload.lead_status)) {
        throw new ApiError(400, `حالة Lead غير صالحة: ${payload.lead_status}`);
      }
      // ← كان مفقوداً: منع التحويل الوهمي عبر PATCH
      if (payload.lead_status === 'converted') {
        throw new ApiError(400, 'لا يمكن ضبط الحالة إلى converted يدوياً — استخدم /leads/:id/convert');
      }
    }

    // full_name مُولَّد — لا نمرّره أبداً
    const patch = { ...payload };
    delete patch.full_name;
    delete patch.lead_number;
    delete patch.converted_to_customer_id;
    delete patch.converted_at;
    delete patch.converted_by;

    if (patch.first_name !== undefined) patch.first_name = norm(patch.first_name) || existing.first_name;
    if (patch.last_name  !== undefined) patch.last_name  = norm(patch.last_name);

    return Lead.update(companyId, id, patch, client);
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

// ═══════════════════════════════════════════════════════════════
// تحويل إلى عميل (مع كشف التكرار حسب الإعداد)
// ═══════════════════════════════════════════════════════════════
async function convertToCustomer(companyId, userId, id) {
  return runInTx(companyId, userId, async (client) => {
    await ensureCrmModuleEnabled(client, companyId);

    const lead = await Lead.lockById(companyId, id, client);
    if (!lead) throw new ApiError(404, 'العميل المحتمل غير موجود');

    if (lead.lead_status === 'converted' && lead.converted_to_customer_id) {
      throw new ApiError(400, 'العميل المحتمل تم تحويله مسبقاً');
    }

    const email = norm(lead.email);
    const phone = norm(lead.phone) || norm(lead.mobile);

    let customerId = null;
    let reused = false;

    // ✅ تفعيل crm_duplicate_detection_enabled
    const dupCheck = (await getSetting(client, companyId, 'crm_duplicate_detection_enabled', true)) !== false;
    if (dupCheck && (email || phone)) {
      const { rows: dup } = await client.query(
        `SELECT id, name FROM customers
          WHERE company_id = $1 AND is_active = true
            AND ( ($2::text IS NOT NULL AND lower(email) = lower($2))
               OR ($3::text IS NOT NULL AND phone = $3) )
          ORDER BY created_at ASC
          LIMIT 1`,
        [companyId, email, phone]
      );
      if (dup.length) {
        customerId = dup[0].id;
        reused = true;
      }
    }

    if (!customerId) {
      const { rows: customerRows } = await client.query(
        `INSERT INTO customers (company_id, name, email, phone, address, is_active)
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id`,
        [
          companyId,
          norm(lead.company_name) || norm(lead.full_name) || `${lead.first_name} ${lead.last_name || ''}`.trim(),
          email,
          phone,
          norm(lead.address),
        ]
      );
      customerId = customerRows[0].id;
    }

    await Lead.markConverted(companyId, id, customerId, userId, client);

    return { lead_id: id, customer_id: customerId, existing_customer_reused: reused };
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