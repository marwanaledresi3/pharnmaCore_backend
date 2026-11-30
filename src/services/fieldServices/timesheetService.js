// services/fieldServices/timesheetService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const WorkOrderTimesheet = require('../../models/WorkOrderTimesheet');
const { setTenantContext } = require('../treasury/treasuryHelper');

function parsePositiveNumber(value, fieldName) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new ApiError(400, `${fieldName} يجب أن يكون أكبر من صفر`);
  }
  return num;
}

function parseNonNegativeNumber(value, fieldName, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new ApiError(400, `${fieldName} لا يمكن أن يكون سالباً`);
  }
  return num;
}

function mapPgTimesheetError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'سجل ساعات العمل مكرر');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'أمر العمل أو الموظف المحدد غير موجود');
  }
  if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
    return new ApiError(400, 'التواريخ أو القيم المدخلة تخالف قيود قاعدة البيانات');
  }
  if (err.code === 'P0001') {
    return new ApiError(400, err.message || 'تعذر إتمام عملية سجل الساعات');
  }

  return err;
}

async function ensureServicesModuleEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1, 'services') AS enabled`,
    [companyId]
  );
  if (!rows[0]?.enabled) {
    throw new ApiError(403, 'وحدة الخدمات غير مفعلة لهذه الشركة');
  }
}

async function logHours(companyId, userId, workOrderId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureServicesModuleEnabled(client, companyId);

    const woChk = await client.query(
      `SELECT id, status FROM work_orders WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [workOrderId, companyId]
    );
    if (!woChk.rowCount) throw new ApiError(404, 'أمر العمل غير موجود');
    if (['invoiced', 'closed', 'cancelled', 'rejected'].includes(woChk.rows[0].status)) {
      throw new ApiError(400, 'لا يمكن تسجيل ساعات على أمر عمل مفوتر أو مقفل أو ملغى');
    }

    if (!payload.employee_id) {
      throw new ApiError(400, 'الموظف (employee_id) مطلوب');
    }

    const hours = parsePositiveNumber(payload.hours_worked, 'عدد الساعات');
    const hourlyCostRate = parseNonNegativeNumber(
      payload.hourly_cost_rate,
      'سعر تكلفة الساعة',
      0
    );
    const hourlyBillRate = parseNonNegativeNumber(
      payload.hourly_bill_rate,
      'سعر فوترة الساعة',
      0
    );

    const status = payload.auto_approve ? 'approved' : 'draft';
    const created = await WorkOrderTimesheet.create(
      companyId,
      userId,
      workOrderId,
      {
        ...payload,
        hours_worked: hours,
        hourly_cost_rate: hourlyCostRate,
        hourly_bill_rate: hourlyBillRate,
        status,
      },
      client
    );

    await client.query('COMMIT');
    return created;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgTimesheetError(err);
  } finally {
    client.release();
  }
}

async function updateEntry(companyId, userId, timesheetId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureServicesModuleEnabled(client, companyId);

    const lockRes = await client.query(
      `SELECT id, status FROM work_order_timesheets WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [timesheetId, companyId]
    );
    if (!lockRes.rowCount) throw new ApiError(404, 'سجل الساعات غير موجود');
    if (lockRes.rows[0].status !== 'draft') {
      throw new ApiError(400, `لا يمكن تعديل سجل ساعات في حالة "${lockRes.rows[0].status}"`);
    }

    const nextPayload = { ...payload };
    if (payload.hours_worked !== undefined) {
      nextPayload.hours_worked = parsePositiveNumber(payload.hours_worked, 'عدد الساعات');
    }
    if (payload.hourly_cost_rate !== undefined) {
      nextPayload.hourly_cost_rate = parseNonNegativeNumber(
        payload.hourly_cost_rate,
        'سعر تكلفة الساعة',
        0
      );
    }
    if (payload.hourly_bill_rate !== undefined) {
      nextPayload.hourly_bill_rate = parseNonNegativeNumber(
        payload.hourly_bill_rate,
        'سعر فوترة الساعة',
        0
      );
    }

    const updated = await WorkOrderTimesheet.updateDraft(companyId, timesheetId, nextPayload, client);
    if (!updated) throw new ApiError(404, 'تعذر تحديث سجل الساعات');

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgTimesheetError(err);
  } finally {
    client.release();
  }
}

async function decide(companyId, userId, timesheetId, decision) {
  if (!['approved', 'rejected'].includes(decision)) {
    throw new ApiError(400, 'قرار الاعتماد غير صالح');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureServicesModuleEnabled(client, companyId);

    const lockRes = await client.query(
      `SELECT id, status FROM work_order_timesheets WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [timesheetId, companyId]
    );
    if (!lockRes.rowCount) throw new ApiError(404, 'سجل الساعات غير موجود');
    if (lockRes.rows[0].status !== 'draft') {
      throw new ApiError(400, 'تم البت في سجل الساعات مسبقاً');
    }

    const updated = await WorkOrderTimesheet.updateDecision(
      companyId,
      userId,
      timesheetId,
      decision,
      client
    );
    if (!updated) throw new ApiError(404, 'سجل الساعات غير موجود أو تم البت فيه مسبقاً');

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgTimesheetError(err);
  } finally {
    client.release();
  }
}

async function removeDraft(companyId, userId, timesheetId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureServicesModuleEnabled(client, companyId);

    const lockRes = await client.query(
      `SELECT id, status FROM work_order_timesheets WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [timesheetId, companyId]
    );
    if (!lockRes.rowCount) throw new ApiError(404, 'سجل الساعات غير موجود');
    if (lockRes.rows[0].status !== 'draft') {
      throw new ApiError(400, 'لا يمكن حذف سجل ساعات معتمد أو مرفوض');
    }

    const deleted = await WorkOrderTimesheet.deleteDraft(companyId, timesheetId, client);
    if (!deleted) throw new ApiError(404, 'تعذر حذف سجل الساعات');

    await client.query('COMMIT');
    return deleted;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgTimesheetError(err);
  } finally {
    client.release();
  }
}

async function listEntries(companyId, filters = {}) {
  return WorkOrderTimesheet.list(companyId, filters);
}

async function getEntryById(companyId, timesheetId) {
  return WorkOrderTimesheet.findById(companyId, timesheetId);
}

async function getSummary(companyId, filters = {}) {
  return WorkOrderTimesheet.getSummary(companyId, filters);
}

module.exports = {
  logHours,
  updateEntry,
  decide,
  removeDraft,
  listEntries,
  getEntryById,
  getSummary,
};