// services/manufacturing/productionOutputService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const ProductionOutput = require('../../models/ProductionOutput');
const { setTenantContext } = require('../treasury/treasuryHelper');

function isPlainObject(val) {
  return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function normalizeDateString(value, fieldName) {
  if (value === null || value === undefined || value === '') return null;
  const str = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    throw new ApiError(400, `صيغة التاريخ في (${fieldName}) يجب أن تكون YYYY-MM-DD`);
  }
  const parsed = new Date(`${str}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== str) {
    throw new ApiError(400, `التاريخ في (${fieldName}) غير صالح`);
  }
  return str;
}

function parsePositiveNumber(value, fieldName) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    throw new ApiError(400, `القيمة في (${fieldName}) يجب أن تكون أكبر من صفر`);
  }
  return num;
}

function parseNonNegativeNumber(value, fieldName, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    throw new ApiError(400, `القيمة في (${fieldName}) لا يمكن أن تكون سالبة`);
  }
  return num;
}

function resolvePayloadAndActor(arg1, arg2) {
  if (arg2 !== undefined) {
    return {
      actorId: arg1 || null,
      payload: isPlainObject(arg2) ? arg2 : {},
    };
  }
  if (isPlainObject(arg1)) {
    return {
      actorId: arg1.actor_id || arg1.actorId || arg1.updated_by || arg1.created_by || null,
      payload: arg1,
    };
  }
  return {
    actorId: arg1 || null,
    payload: {},
  };
}

async function ensureModuleEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1, 'manufacturing') AS enabled`,
    [companyId]
  );
  if (!rows[0]?.enabled) {
    throw new ApiError(403, 'وحدة التصنيع غير مفعلة لهذه الشركة');
  }
}

async function validateReferences(client, companyId, data, { isCreate = false } = {}) {
  if (isCreate || data.production_order_id !== undefined) {
    if (!data.production_order_id) {
      throw new ApiError(400, 'أمر الإنتاج (production_order_id) مطلوب');
    }
    const { rows } = await client.query(
      `SELECT id, status, product_id, target_warehouse_id, planned_quantity, produced_quantity
         FROM production_orders
        WHERE id = $1 AND company_id = $2`,
      [data.production_order_id, companyId]
    );
    if (!rows[0]) {
      throw new ApiError(400, 'أمر الإنتاج غير موجود');
    }
    if (['closed', 'cancelled', 'rejected'].includes(rows[0].status)) {
      throw new ApiError(400, `لا يمكن ربط توريد إنتاج بأمر إنتاج بحالة (${rows[0].status})`);
    }
  }

  if (isCreate || data.product_id !== undefined) {
    if (!data.product_id) {
      throw new ApiError(400, 'الصنف (product_id) مطلوب');
    }
    const { rows } = await client.query(
      `SELECT id, is_active, track_inventory, track_batches, track_expiry
         FROM products
        WHERE id = $1 AND company_id = $2`,
      [data.product_id, companyId]
    );
    if (!rows[0]) {
      throw new ApiError(400, 'الصنف غير موجود');
    }
    if (rows[0].is_active === false) {
      throw new ApiError(400, 'الصنف غير نشط');
    }
  }

  if (isCreate || data.warehouse_id !== undefined) {
    if (!data.warehouse_id) {
      throw new ApiError(400, 'المستودع (warehouse_id) مطلوب');
    }
    const { rows } = await client.query(
      `SELECT id, is_active
         FROM warehouses
        WHERE id = $1 AND company_id = $2`,
      [data.warehouse_id, companyId]
    );
    if (!rows[0]) {
      throw new ApiError(400, 'المستودع غير موجود');
    }
    if (rows[0].is_active === false) {
      throw new ApiError(400, 'المستودع غير نشط');
    }
  }

  if (data.batch_id) {
    const productId = data.product_id;
    const warehouseId = data.warehouse_id;
    const { rows } = await client.query(
      `SELECT id, product_id, warehouse_id
         FROM product_batches
        WHERE id = $1 AND company_id = $2`,
      [data.batch_id, companyId]
    );
    if (!rows[0]) {
      throw new ApiError(400, 'الدفعة (batch_id) غير موجودة');
    }
    if (productId && rows[0].product_id !== productId) {
      throw new ApiError(400, 'الدفعة المحددة لا تتبع نفس الصنف');
    }
    if (warehouseId && rows[0].warehouse_id !== warehouseId) {
      throw new ApiError(400, 'الدفعة المحددة لا تتبع نفس المستودع');
    }
  }

  if (data.unit_id) {
    const { rows } = await client.query(
      `SELECT id FROM units WHERE id = $1`,
      [data.unit_id]
    );
    if (!rows[0]) {
      throw new ApiError(400, 'وحدة القياس (unit_id) غير موجودة');
    }
  }
}

function normalizeCreatePayload(raw, userId) {
  const outputNumber = raw.output_number ? String(raw.output_number).trim() : '';
  if (!outputNumber) {
    throw new ApiError(400, 'رقم مستند التوريد (output_number) مطلوب');
  }

  const outputType = raw.output_type || 'finished_good';
  if (!ProductionOutput.VALID_OUTPUT_TYPES.includes(outputType)) {
    throw new ApiError(400, `نوع التوريد غير صالح: ${outputType}`);
  }

  const qcStatus = raw.qc_status || 'not_required';
  if (!ProductionOutput.VALID_QC_STATUSES.includes(qcStatus)) {
    throw new ApiError(400, `حالة فحص الجودة غير صالحة: ${qcStatus}`);
  }

  const quantity = parsePositiveNumber(raw.quantity, 'quantity');
  const conversionFactor =
    raw.conversion_factor !== undefined && raw.conversion_factor !== null && raw.conversion_factor !== ''
      ? parsePositiveNumber(raw.conversion_factor, 'conversion_factor')
      : 1;

  const baseQuantity =
    raw.base_quantity !== undefined && raw.base_quantity !== null && raw.base_quantity !== ''
      ? parsePositiveNumber(raw.base_quantity, 'base_quantity')
      : Number((quantity * conversionFactor).toFixed(3));

  const unitCost = parseNonNegativeNumber(raw.unit_cost, 'unit_cost', 0);
  const totalCost =
    raw.total_cost !== undefined && raw.total_cost !== null && raw.total_cost !== ''
      ? parseNonNegativeNumber(raw.total_cost, 'total_cost', 0)
      : Number((baseQuantity * unitCost).toFixed(2));

  const outputDate = normalizeDateString(raw.output_date, 'output_date');
  const expiryDate = normalizeDateString(raw.expiry_date, 'expiry_date');

  return {
    output_number: outputNumber,
    production_order_id: raw.production_order_id,
    output_type: outputType,
    output_date: outputDate,
    product_id: raw.product_id,
    warehouse_id: raw.warehouse_id,
    batch_id: raw.batch_id || null,
    batch_number: raw.batch_number ? String(raw.batch_number).trim() : null,
    expiry_date: expiryDate,
    unit_id: raw.unit_id || null,
    conversion_factor: conversionFactor,
    quantity,
    base_quantity: baseQuantity,
    unit_cost: unitCost,
    total_cost: totalCost,
    qc_status: qcStatus,
    notes: raw.notes !== undefined ? raw.notes : null,
    created_by: raw.created_by || userId || null,
  };
}

function normalizeUpdatePayload(raw, existing) {
  const next = {};

  if (raw.output_type !== undefined) {
    if (!ProductionOutput.VALID_OUTPUT_TYPES.includes(raw.output_type)) {
      throw new ApiError(400, `نوع التوريد غير صالح: ${raw.output_type}`);
    }
    next.output_type = raw.output_type;
  }

  if (raw.qc_status !== undefined) {
    if (!ProductionOutput.VALID_QC_STATUSES.includes(raw.qc_status)) {
      throw new ApiError(400, `حالة فحص الجودة غير صالحة: ${raw.qc_status}`);
    }
    next.qc_status = raw.qc_status;
  }

  if (raw.output_date !== undefined) {
    next.output_date = normalizeDateString(raw.output_date, 'output_date');
  }

  if (raw.expiry_date !== undefined) {
    next.expiry_date = normalizeDateString(raw.expiry_date, 'expiry_date');
  }

  if (raw.product_id !== undefined) {
    if (!raw.product_id) throw new ApiError(400, 'الصنف (product_id) لا يمكن أن يكون فارغاً');
    next.product_id = raw.product_id;
  }

  if (raw.warehouse_id !== undefined) {
    if (!raw.warehouse_id) throw new ApiError(400, 'المستودع (warehouse_id) لا يمكن أن يكون فارغاً');
    next.warehouse_id = raw.warehouse_id;
  }

  if (raw.batch_id !== undefined) {
    next.batch_id = raw.batch_id || null;
  }

  if (raw.batch_number !== undefined) {
    next.batch_number = raw.batch_number ? String(raw.batch_number).trim() : null;
  }

  if (raw.unit_id !== undefined) {
    next.unit_id = raw.unit_id || null;
  }

  if (raw.notes !== undefined) {
    next.notes = raw.notes;
  }

  if (raw.quantity !== undefined) {
    next.quantity = parsePositiveNumber(raw.quantity, 'quantity');
  }

  if (raw.conversion_factor !== undefined) {
    next.conversion_factor = parsePositiveNumber(raw.conversion_factor, 'conversion_factor');
  }

  if (raw.base_quantity !== undefined && raw.base_quantity !== null && raw.base_quantity !== '') {
    next.base_quantity = parsePositiveNumber(raw.base_quantity, 'base_quantity');
  } else if (raw.quantity !== undefined || raw.conversion_factor !== undefined) {
    const qty = next.quantity !== undefined ? next.quantity : Number(existing.quantity);
    const conv =
      next.conversion_factor !== undefined
        ? next.conversion_factor
        : Number(existing.conversion_factor);
    next.base_quantity = Number((qty * conv).toFixed(3));
  }

  if (raw.unit_cost !== undefined) {
    next.unit_cost = parseNonNegativeNumber(raw.unit_cost, 'unit_cost', 0);
  }

  if (raw.total_cost !== undefined && raw.total_cost !== null && raw.total_cost !== '') {
    next.total_cost = parseNonNegativeNumber(raw.total_cost, 'total_cost', 0);
  } else if (
    raw.unit_cost !== undefined ||
    raw.quantity !== undefined ||
    raw.conversion_factor !== undefined ||
    raw.base_quantity !== undefined
  ) {
    const baseQty =
      next.base_quantity !== undefined ? next.base_quantity : Number(existing.base_quantity);
    const uCost = next.unit_cost !== undefined ? next.unit_cost : Number(existing.unit_cost || 0);
    next.total_cost = Number((baseQty * uCost).toFixed(2));
  }

  return next;
}

function mapPgError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'رقم مستند التوريد موجود مسبقاً لهذه الشركة');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514') {
    return new ApiError(400, 'إحدى القيم المدخلة تخالف قيود التحقق في قاعدة البيانات');
  }
  if (err.code === 'P0001') {
    return new ApiError(400, err.message || 'تعذر إتمام عملية توريد الإنتاج');
  }

  return err;
}

async function list(companyId, filters = {}) {
  return ProductionOutput.list(companyId, filters);
}

async function getById(companyId, id) {
  const row = await ProductionOutput.findById(companyId, id);
  if (!row) throw new ApiError(404, 'مستند توريد الإنتاج غير موجود');
  return row;
}

async function create(companyId, userIdOrPayload, maybePayload) {
  const { actorId, payload } = resolvePayloadAndActor(userIdOrPayload, maybePayload);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, actorId);
    await ensureModuleEnabled(client, companyId);

    const normalized = normalizeCreatePayload(payload, actorId);
    await validateReferences(client, companyId, normalized, { isCreate: true });

    const created = await ProductionOutput.create(companyId, normalized, client);
    await client.query('COMMIT');
    return created;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function update(companyId, id, userIdOrPayload, maybePayload) {
  const { actorId, payload } = resolvePayloadAndActor(userIdOrPayload, maybePayload);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, actorId);
    await ensureModuleEnabled(client, companyId);

    const existing = await ProductionOutput.findById(companyId, id, client);
    if (!existing) {
      throw new ApiError(404, 'مستند توريد الإنتاج غير موجود');
    }
    if (existing.status !== 'draft') {
      throw new ApiError(400, `لا يمكن تعديل مستند التوريد وهو بحالة (${existing.status})`);
    }

    const normalized = normalizeUpdatePayload(payload, existing);
    await validateReferences(
      client,
      companyId,
      {
        ...existing,
        ...normalized,
        product_id: normalized.product_id ?? existing.product_id,
        warehouse_id: normalized.warehouse_id ?? existing.warehouse_id,
      },
      { isCreate: false }
    );

    const updated = await ProductionOutput.updateDraft(companyId, id, normalized, client);
    if (!updated) {
      throw new ApiError(409, 'تعذر تحديث مستند التوريد لتغير حالته أثناء التنفيذ');
    }

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function updateQcStatus(companyId, id, userIdOrData, maybeData) {
  const { actorId, payload } = resolvePayloadAndActor(userIdOrData, maybeData);
  const qcStatus = payload.qc_status || payload.status;
  const notes = payload.notes !== undefined ? payload.notes : null;

  if (!qcStatus || !ProductionOutput.VALID_QC_STATUSES.includes(qcStatus)) {
    throw new ApiError(400, `حالة فحص الجودة غير صالحة: ${qcStatus}`);
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, actorId);
    await ensureModuleEnabled(client, companyId);

    const existing = await ProductionOutput.findById(companyId, id, client);
    if (!existing) {
      throw new ApiError(404, 'مستند توريد الإنتاج غير موجود');
    }
    if (existing.status === 'cancelled') {
      throw new ApiError(400, 'لا يمكن تحديث فحص الجودة لمستند ملغى');
    }

    const updated = await ProductionOutput.updateQcStatus(companyId, id, qcStatus, notes, client);
    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function post(companyId, id, actorId = null, { requirePassedQc = false } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, actorId);
    await ensureModuleEnabled(client, companyId);

    const existing = await ProductionOutput.findById(companyId, id, client);
    if (!existing) {
      throw new ApiError(404, 'مستند توريد الإنتاج غير موجود');
    }
    if (existing.status !== 'draft') {
      throw new ApiError(400, `مستند التوريد مرحّل أو ملغى بالفعل (الحالة الحالية: ${existing.status})`);
    }
    if (existing.qc_status === 'failed') {
      throw new ApiError(400, 'لا يمكن ترحيل مستند توريد فشل في فحص الجودة');
    }
    if (requirePassedQc && existing.qc_status === 'pending') {
      throw new ApiError(400, 'يجب إنهاء فحص الجودة واعتماده قبل ترحيل مستند التوريد');
    }

    const posted = await ProductionOutput.post(companyId, id, actorId, client);
    await client.query('COMMIT');
    return posted;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function cancel(companyId, id, userIdOrData, maybeData) {
  const { actorId, payload } = resolvePayloadAndActor(userIdOrData, maybeData);
  const notes = payload.notes !== undefined ? payload.notes : null;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, actorId);

    const existing = await ProductionOutput.findById(companyId, id, client);
    if (!existing) {
      throw new ApiError(404, 'مستند توريد الإنتاج غير موجود');
    }
    if (existing.status === 'posted') {
      throw new ApiError(400, 'لا يمكن إلغاء مستند توريد مرحّل مباشرة');
    }
    if (existing.status === 'cancelled') {
      throw new ApiError(400, 'مستند التوريد ملغى مسبقاً');
    }

    const cancelled = await ProductionOutput.cancel(companyId, id, notes, client);
    await client.query('COMMIT');
    return cancelled;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function removeDraft(companyId, id, actorId = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, actorId);

    const existing = await ProductionOutput.findById(companyId, id, client);
    if (!existing) {
      throw new ApiError(404, 'مستند توريد الإنتاج غير موجود');
    }
    if (existing.status !== 'draft') {
      throw new ApiError(400, 'يمكن حذف مستندات التوريد في حالة المسودة (draft) فقط');
    }

    await ProductionOutput.removeDraft(companyId, id, client);
    await client.query('COMMIT');
    return { id, deleted: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

module.exports = {
  list,
  getById,
  create,
  update,
  updateQcStatus,
  post,
  cancel,
  removeDraft,
};