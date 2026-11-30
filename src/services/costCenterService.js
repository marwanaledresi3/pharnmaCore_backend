// services/costCenterService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const CostCenter = require('../models/CostCenter');

function buildTree(items) {
  const map = new Map();
  const roots = [];

  for (const item of items) {
    map.set(item.id, { ...item, children: [] });
  }

  for (const node of map.values()) {
    if (node.parent_id && map.has(node.parent_id)) {
      map.get(node.parent_id).children.push(node);
    } else {
      roots.push(node);
    }
  }
  return roots;
}

async function list(companyId, filters = {}) {
  const items = await CostCenter.list(companyId, filters);
  if (filters.tree === 'true' || filters.tree === true) {
    return buildTree(items);
  }
  return items;
}

async function getById(companyId, id) {
  const cc = await CostCenter.findById(companyId, id);
  if (!cc) throw new ApiError(404, 'مركز التكلفة غير موجود');
  return cc;
}

async function create(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
      [String(companyId), userId ? String(userId) : '']
    );

    const created = await CostCenter.create(client, companyId, userId, payload);
    const full = await CostCenter.findById(companyId, created.id, client);

    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      throw new ApiError(409, 'كود مركز التكلفة موجود مسبقاً لهذه الشركة');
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
    await client.query(
      `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
      [String(companyId), userId ? String(userId) : '']
    );

    const existing = await CostCenter.findById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'مركز التكلفة غير موجود');

    await CostCenter.update(client, companyId, id, payload);
    const full = await CostCenter.findById(companyId, id, client);

    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      throw new ApiError(409, 'كود مركز التكلفة موجود مسبقاً لهذه الشركة');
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
    await client.query(
      `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
      [String(companyId), userId ? String(userId) : '']
    );

    const existing = await CostCenter.findById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'مركز التكلفة غير موجود');

    await CostCenter.delete(client, companyId, id);

    await client.query('COMMIT');
    return { id, deleted: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function summaryReport(companyId, filters = {}) {
  return CostCenter.getSummaryReport(companyId, filters);
}

module.exports = { list, getById, create, update, remove, summaryReport };