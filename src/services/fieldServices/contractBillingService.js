// services/fieldServices/contractBillingService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const ContractBillingSchedule = require('../../models/ContractBillingSchedule');
const { setTenantContext } = require('../treasury/treasuryHelper');

function mapPgBillingError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'جدولة الفوترة أو القسط موجود مسبقاً');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
    return new ApiError(400, 'التواريخ أو القيم المدخلة تخالف قيود قاعدة البيانات');
  }

  const msg = err?.message || '';
  if (
    err.code === 'P0001' ||
    msg.includes('invoiced periods') ||
    msg.includes('periodic_amount') ||
    msg.includes('Automatic periodic schedule') ||
    msg.includes('Cannot regenerate') ||
    msg.includes('already') ||
    msg.includes('Cannot bill') ||
    msg.includes('not enabled') ||
    msg.includes('Cannot post journal entry into')
  ) {
    return new ApiError(400, msg || 'تعذر إتمام عملية فوترة العقد');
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

async function generateSchedule(companyId, userId, contractId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureServicesModuleEnabled(client, companyId);

    const chk = await client.query(
      `SELECT id FROM service_contracts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [contractId, companyId]
    );
    if (!chk.rowCount) throw new ApiError(404, 'عقد الخدمة غير موجود');

    const r = await client.query(
      `SELECT public.fn_generate_contract_billing_schedule($1) AS generated_count`,
      [contractId]
    );
    const schedules = await ContractBillingSchedule.list(companyId, { contract_id: contractId }, client);

    await client.query('COMMIT');
    return { generated_count: Number(r.rows[0]?.generated_count || 0), schedules };
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgBillingError(err);
  } finally {
    client.release();
  }
}

async function postBilling(companyId, userId, scheduleId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureServicesModuleEnabled(client, companyId);

    const chk = await ContractBillingSchedule.findById(companyId, scheduleId, client);
    if (!chk) throw new ApiError(404, 'دفعة الفوترة غير موجودة');

    const r = await client.query(
      `SELECT public.fn_post_contract_billing($1, $2) AS invoice_id`,
      [scheduleId, userId]
    );
    const updated = await ContractBillingSchedule.findById(companyId, scheduleId, client);

    await client.query('COMMIT');
    return { schedule: updated, invoice_id: r.rows[0]?.invoice_id || null };
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgBillingError(err);
  } finally {
    client.release();
  }
}

async function skipInstallment(companyId, userId, scheduleId, notes = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureServicesModuleEnabled(client, companyId);

    const existing = await ContractBillingSchedule.findById(companyId, scheduleId, client);
    if (!existing) throw new ApiError(404, 'الدفعة غير موجودة');
    if (existing.status !== 'scheduled') {
      throw new ApiError(400, `لا يمكن تخطي دفعة في حالة "${existing.status}"`);
    }

    const updated = await ContractBillingSchedule.skip(companyId, scheduleId, notes, client);
    if (!updated) throw new ApiError(404, 'تعذر تحديث حالة الدفعة');

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgBillingError(err);
  } finally {
    client.release();
  }
}

async function unskipInstallment(companyId, userId, scheduleId, notes = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureServicesModuleEnabled(client, companyId);

    const existing = await ContractBillingSchedule.findById(companyId, scheduleId, client);
    if (!existing) throw new ApiError(404, 'الدفعة غير موجودة');
    if (existing.status !== 'skipped') {
      throw new ApiError(
        400,
        `لا يمكن إعادة تفعيل دفعة ليست في حالة "skipped" (الحالة الحالية: ${existing.status})`
      );
    }

    const updated = await ContractBillingSchedule.unskip(companyId, scheduleId, notes, client);
    if (!updated) throw new ApiError(404, 'تعذر إعادة تفعيل الدفعة');

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgBillingError(err);
  } finally {
    client.release();
  }
}

async function listSchedules(companyId, filters = {}) {
  return ContractBillingSchedule.list(companyId, filters);
}

async function getScheduleSummary(companyId, contractId = null) {
  return ContractBillingSchedule.getSummary(companyId, contractId);
}

async function listDueSchedules(companyId, asOfDate = null) {
  return ContractBillingSchedule.listDueForBilling(companyId, asOfDate);
}

module.exports = {
  generateSchedule,
  postBilling,
  skipInstallment,
  unskipInstallment,
  listSchedules,
  getScheduleSummary,
  listDueSchedules,
};