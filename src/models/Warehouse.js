const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

const VALID_WAREHOUSE_TYPES = [
  'main',
  'branch',
  'raw_materials',
  'wip',
  'finished_goods',
  'site',
  'scrap',
  'transit',
];

function assertValidWarehouseType(type) {
  if (!VALID_WAREHOUSE_TYPES.includes(type)) {
    throw new ApiError(
      400,
      `Invalid warehouse_type: '${type}'. Allowed: ${VALID_WAREHOUSE_TYPES.join(', ')}`
    );
  }
}

class Warehouse {
  static async list(companyId, { warehouse_type, is_active } = {}) {
    const params = [companyId];
    const conds = ['company_id = $1'];

    if (warehouse_type) {
      assertValidWarehouseType(warehouse_type);
      params.push(warehouse_type);
      conds.push(`warehouse_type = $${params.length}`);
    }

    if (is_active !== undefined) {
      const activeBool =
        typeof is_active === 'boolean' ? is_active : is_active === 'true';
      params.push(activeBool);
      conds.push(`is_active = $${params.length}`);
    }

    const r = await pool.query(
      `SELECT id, name, location, warehouse_type, is_active, created_at
       FROM warehouses
       WHERE ${conds.join(' AND ')}
       ORDER BY name`,
      params
    );
    return r.rows;
  }

  static async findById(companyId, id) {
    const r = await pool.query(
      `SELECT id, name, location, warehouse_type, is_active, created_at
       FROM warehouses
       WHERE id = $1 AND company_id = $2`,
      [id, companyId]
    );
    return r.rows[0] || null;
  }

  static async create(client, companyId, { name, location, warehouse_type = 'main' }) {
    const executor = client || pool;
    const wType = warehouse_type || 'main';
    assertValidWarehouseType(wType);

    const r = await executor.query(
      `INSERT INTO warehouses (company_id, name, location, warehouse_type)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, location, warehouse_type, is_active, created_at`,
      [companyId, name, location || null, wType]
    );
    return r.rows[0];
  }

  static async update(companyId, id, payload) {
    const allowed = ['name', 'location', 'warehouse_type', 'is_active'];
    const fields = [];
    const params = [];

    for (const k of allowed) {
      if (payload[k] !== undefined) {
        if (k === 'warehouse_type') {
          assertValidWarehouseType(payload[k]);
        }
        params.push(payload[k]);
        fields.push(`${k} = $${params.length}`);
      }
    }

    if (!fields.length) return null;

    params.push(id, companyId);
    const r = await pool.query(
      `UPDATE warehouses SET ${fields.join(', ')}
       WHERE id = $${params.length - 1} AND company_id = $${params.length}
       RETURNING id, name, location, warehouse_type, is_active, created_at`,
      params
    );
    return r.rows[0] || null;
  }

  static async delete(companyId, id) {
    const r = await pool.query(
      `DELETE FROM warehouses WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId]
    );
    return r.rowCount > 0;
  }
}

module.exports = Warehouse;
module.exports.VALID_WAREHOUSE_TYPES = VALID_WAREHOUSE_TYPES;