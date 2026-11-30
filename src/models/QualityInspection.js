// models/QualityInspection.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

const VALID_REFERENCE_TYPES = [
  'production_output',
  'production_order',
  'goods_receipt',
  'product_batch',
];

const VALID_RESULTS = ['pending', 'passed', 'partial', 'failed'];

function paginate(page, limit, def = 20, max = 100) {
  const safeLimit = Math.min(Math.max(Number(limit) || def, 1), max);
  const safePage = Math.max(Number(page) || 1, 1);
  return { page: safePage, limit: safeLimit, offset: (safePage - 1) * safeLimit };
}

class QualityInspection {
  static async list(
    companyId,
    {
      reference_type,
      reference_id,
      product_id,
      result,
      date_from,
      date_to,
      page = 1,
      limit = 20,
    } = {},
    client = null
  ) {
    const executor = client || pool;
    const { page: safePage, limit: safeLimit, offset } = paginate(page, limit);

    const params = [companyId];
    const conds = ['qi.company_id = $1'];

    if (reference_type) {
      if (!VALID_REFERENCE_TYPES.includes(reference_type)) {
        throw new ApiError(400, `نوع مرجع فحص الجودة غير صالح: ${reference_type}`);
      }
      params.push(reference_type);
      conds.push(`qi.reference_type = $${params.length}`);
    }
    if (reference_id) {
      params.push(reference_id);
      conds.push(`qi.reference_id = $${params.length}`);
    }
    if (product_id) {
      params.push(product_id);
      conds.push(`qi.product_id = $${params.length}`);
    }
    if (result) {
      if (!VALID_RESULTS.includes(result)) {
        throw new ApiError(400, `نتيجة فحص الجودة غير صالحة: ${result}`);
      }
      params.push(result);
      conds.push(`qi.result = $${params.length}`);
    }
    if (date_from) {
      params.push(date_from);
      conds.push(`qi.inspection_date >= $${params.length}`);
    }
    if (date_to) {
      params.push(date_to);
      conds.push(`qi.inspection_date <= $${params.length}`);
    }

    const where = conds.join(' AND ');
    const countRes = await executor.query(
      `SELECT COUNT(*)::int AS total FROM quality_inspections qi WHERE ${where}`,
      params
    );
    const total = countRes.rows[0].total;

    const listParams = [...params, safeLimit, offset];
    const { rows } = await executor.query(
      `SELECT
         qi.*,
         p.sku AS product_sku,
         p.name AS product_name,
         e.full_name AS inspector_name,
         pb.batch_number
       FROM quality_inspections qi
       JOIN products p ON p.id = qi.product_id AND p.company_id = qi.company_id
       LEFT JOIN employees e ON e.id = qi.inspector_employee_id AND e.company_id = qi.company_id
       LEFT JOIN product_batches pb ON pb.id = qi.batch_id AND pb.company_id = qi.company_id
       WHERE ${where}
       ORDER BY qi.inspection_date DESC, qi.created_at DESC
       LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );

    return {
      items: rows,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        pages: Math.ceil(total / safeLimit),
      },
    };
  }

  static async findById(companyId, id, client = null) {
    const executor = client || pool;
    const { rows } = await executor.query(
      `SELECT
         qi.*,
         p.sku AS product_sku,
         p.name AS product_name,
         e.full_name AS inspector_name,
         pb.batch_number
       FROM quality_inspections qi
       JOIN products p ON p.id = qi.product_id AND p.company_id = qi.company_id
       LEFT JOIN employees e ON e.id = qi.inspector_employee_id AND e.company_id = qi.company_id
       LEFT JOIN product_batches pb ON pb.id = qi.batch_id AND pb.company_id = qi.company_id
       WHERE qi.id = $1 AND qi.company_id = $2`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async lockById(client, companyId, id) {
    const { rows } = await client.query(
      `SELECT * FROM quality_inspections WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    return rows[0] || null;
  }

  static async create(client, companyId, data) {
    const executor = client || pool;

    if (!VALID_REFERENCE_TYPES.includes(data.reference_type)) {
      throw new ApiError(400, `نوع مرجع فحص الجودة غير صالح: ${data.reference_type}`);
    }
    if (!VALID_RESULTS.includes(data.result)) {
      throw new ApiError(400, `نتيجة فحص الجودة غير صالحة: ${data.result}`);
    }

    const { rows } = await executor.query(
      `INSERT INTO quality_inspections (
         company_id, inspection_number, inspection_date,
         reference_type, reference_id, product_id, batch_id,
         inspected_quantity, passed_quantity, failed_quantity, result,
         inspector_employee_id, checklist_results, corrective_action, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,$16)
       RETURNING *`,
      [
        companyId,
        data.inspection_number,
        data.inspection_date,
        data.reference_type,
        data.reference_id,
        data.product_id,
        data.batch_id || null,
        data.inspected_quantity,
        data.passed_quantity,
        data.failed_quantity,
        data.result,
        data.inspector_employee_id || null,
        JSON.stringify(data.checklist_results || []),
        data.corrective_action || null,
        data.notes || null,
        data.created_by || null,
      ]
    );
    return rows[0];
  }

  static async update(client, companyId, id, data) {
    const executor = client || pool;

    if (data.result && !VALID_RESULTS.includes(data.result)) {
      throw new ApiError(400, `نتيجة فحص الجودة غير صالحة: ${data.result}`);
    }

    const { rows } = await executor.query(
      `UPDATE quality_inspections
       SET inspected_quantity = $1,
           passed_quantity = $2,
           failed_quantity = $3,
           result = $4,
           inspector_employee_id = COALESCE($5, inspector_employee_id),
           checklist_results = COALESCE($6::jsonb, checklist_results),
           corrective_action = COALESCE($7, corrective_action),
           notes = COALESCE($8, notes)
       WHERE id = $9 AND company_id = $10
       RETURNING *`,
      [
        data.inspected_quantity,
        data.passed_quantity,
        data.failed_quantity,
        data.result,
        data.inspector_employee_id || null,
        data.checklist_results !== undefined ? JSON.stringify(data.checklist_results) : null,
        data.corrective_action !== undefined ? data.corrective_action : null,
        data.notes !== undefined ? data.notes : null,
        id,
        companyId,
      ]
    );
    return rows[0] || null;
  }

  static async syncOutputQcStatus(client, companyId, refType, refId, result) {
    if (refType !== 'production_output') return;
    let qcStatus = 'pending';
    if (result === 'passed' || result === 'partial') qcStatus = 'passed';
    else if (result === 'failed') qcStatus = 'failed';

    await client.query(
      `UPDATE production_outputs SET qc_status = $1 WHERE id = $2 AND company_id = $3`,
      [qcStatus, refId, companyId]
    );
  }
}

module.exports = QualityInspection;
module.exports.VALID_REFERENCE_TYPES = VALID_REFERENCE_TYPES;
module.exports.VALID_RESULTS = VALID_RESULTS;
