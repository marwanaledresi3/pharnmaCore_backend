// services/manufacturing/workCenterService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const WorkCenter = require('../../models/WorkCenter');
const { setTenantContext } = require('../treasury/treasuryHelper');

async function validateReferences(client, companyId, data) {
  if (data.branch_id) {
    const r = await client.query(`SELECT 1 FROM branches WHERE id = $1 AND company_id = $2`, [data.branch_id, companyId]);
    if (!r.rowCount) throw new ApiError(400, 'الفرع غير موجود');
  }
  if (data.cost_center_id) {
    const r = await client.query(
      `SELECT is_active, is_postable FROM cost_centers WHERE id = $1 AND company_id = $2`,
      [data.cost_center_id, companyId]
    );
    if (!r.rowCount || !r.rows[0].is_active || !r.rows[0].is_postable) {
      throw new ApiError(400, 'مركز التكلفة غير موجود أو غير قابل للترحيل');
    }
  }
  for (const accKey of ['wip_account_id', 'overhead_account_id']) {
    if (data[accKey]) {
      const r = await client.query(
        `SELECT is_active FROM chart_of_accounts WHERE id = $1 AND company_id = $2`,
        [data[accKey], companyId]
      );
      if (!r.rowCount || !r.rows[0].is_active) {
        throw new ApiError(400, `الحساب المحاسبي (${accKey}) غير موجود أو غير نشط`);
      }
    }
  }
}

async function list(companyId, filters = {}) {
  return WorkCenter.list(companyId, filters);
}

async function getById(companyId, id) {
  const row = await WorkCenter.findById(companyId, id);
  if (!row) throw new ApiError(404, 'مركز العمل غير موجود');
  return row;
}

async function create(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    await validateReferences(client, companyId, payload);
    const created = await WorkCenter.create(client, companyId, userId, payload);
    const full = await WorkCenter.findById(companyId, created.id, client);

    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      throw new ApiError(409, 'كود مركز العمل موجود مسبقاً');
    }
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

    const existing = await WorkCenter.findById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'مركز العمل غير موجود');

    await validateReferences(client, companyId, payload);
    await WorkCenter.update(client, companyId, id, payload);
    const full = await WorkCenter.findById(companyId, id, client);

    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      throw new ApiError(409, 'كود مركز العمل موجود مسبقاً');
    }
    throw err;
  } finally {
    client.release();
  }
}

async function remove(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const existing = await WorkCenter.findById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'مركز العمل غير موجود');

    await WorkCenter.delete(client, companyId, id);
    await client.query('COMMIT');
    return { id, deleted: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { list, getById, create, update, remove };