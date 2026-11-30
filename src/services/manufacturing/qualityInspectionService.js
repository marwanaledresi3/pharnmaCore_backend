
// services/manufacturing/qualityInspectionService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const QualityInspection = require('../../models/QualityInspection');
const NumberingService = require('../numberingService');
const { setTenantContext } = require('../treasury/treasuryHelper');

function computeResult(inspected, passed, failed, explicitResult) {
  if (explicitResult) return explicitResult;
  if (passed + failed === 0) return 'pending';
  if (failed === 0 && passed === inspected) return 'passed';
  if (passed === 0 && failed > 0) return 'failed';
  return 'partial';
}

function validateQuantities(inspected, passed, failed) {
  if (!Number.isFinite(inspected) || inspected <= 0) {
    throw new ApiError(400, 'الكمية المفحوصة يجب أن تكون أكبر من صفر');
  }
  if (!Number.isFinite(passed) || passed < 0 || !Number.isFinite(failed) || failed < 0) {
    throw new ApiError(400, 'الكميات المقبولة والمرفوضة يجب أن تكون أرقاماً غير سالبة');
  }
  if (passed + failed > inspected + 0.0001) {
    throw new ApiError(400, 'مجموع الكمية المقبولة والمرفوضة يتجاوز الكمية المفحوصة');
  }
}

async function list(companyId, filters = {}) {
  return QualityInspection.list(companyId, filters);
}

async function getById(companyId, id, client = null) {
  const row = await QualityInspection.findById(companyId, id, client);
  if (!row) throw new ApiError(404, 'فحص الجودة غير موجود');
  return row;
}

async function create(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const inspected = Number(payload.inspected_quantity);
    const passed = Number(payload.passed_quantity || 0);
    const failed = Number(payload.failed_quantity || 0);
    validateQuantities(inspected, passed, failed);

    const resStatus = computeResult(inspected, passed, failed, payload.result);
    const inspNumber = await NumberingService.next(client, companyId, 'qc', {
      prefix: 'QC-',
      pad: 5,
    });

    const created = await QualityInspection.create(client, companyId, {
      inspection_number: inspNumber,
      inspection_date: payload.inspection_date || new Date().toISOString().slice(0, 10),
      reference_type: payload.reference_type,
      reference_id: payload.reference_id,
      product_id: payload.product_id,
      batch_id: payload.batch_id || null,
      inspected_quantity: inspected,
      passed_quantity: passed,
      failed_quantity: failed,
      result: resStatus,
      inspector_employee_id: payload.inspector_employee_id || null,
      checklist_results: payload.checklist_results || [],
      corrective_action: payload.corrective_action || null,
      notes: payload.notes || null,
      created_by: userId,
    });

    await QualityInspection.syncOutputQcStatus(
      client,
      companyId,
      payload.reference_type,
      payload.reference_id,
      resStatus
    );

    const full = await getById(companyId, created.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function update(companyId, userId, id, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const existing = await QualityInspection.lockById(client, companyId, id);
    if (!existing) throw new ApiError(404, 'فحص الجودة غير موجود');

    const inspected =
      payload.inspected_quantity !== undefined
        ? Number(payload.inspected_quantity)
        : Number(existing.inspected_quantity);
    const passed =
      payload.passed_quantity !== undefined
        ? Number(payload.passed_quantity)
        : Number(existing.passed_quantity);
    const failed =
      payload.failed_quantity !== undefined
        ? Number(payload.failed_quantity)
        : Number(existing.failed_quantity);

    validateQuantities(inspected, passed, failed);

    const resStatus = computeResult(inspected, passed, failed, payload.result);

    await QualityInspection.update(client, companyId, id, {
      inspected_quantity: inspected,
      passed_quantity: passed,
      failed_quantity: failed,
      result: resStatus,
      inspector_employee_id: payload.inspector_employee_id,
      checklist_results: payload.checklist_results,
      corrective_action: payload.corrective_action,
      notes: payload.notes,
    });

    await QualityInspection.syncOutputQcStatus(
      client,
      companyId,
      existing.reference_type,
      existing.reference_id,
      resStatus
    );

    const full = await getById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { list, getById, create, update };