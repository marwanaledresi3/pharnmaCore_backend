// services/manufacturing/productionConsumptionService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const ProductionConsumption = require('../../models/ProductionConsumption');
const { setTenantContext } = require('../treasury/treasuryHelper');

const VALID_CONSUMPTION_TYPES = ['issue', 'return'];
const VALID_STATUSES = ['draft', 'posted', 'cancelled'];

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

async function validateHeaderReferences(client, companyId, data, { isCreate = false } = {}) {
  if (isCreate || data.production_order_id !== undefined) {
    if (!data.production_order_id) {
      throw new ApiError(400, 'أمر الإنتاج (production_order_id) مطلوب');
    }
    const { rows } = await client.query(
      `SELECT id, status, source_warehouse_id, wip_warehouse_id
         FROM production_orders
        WHERE id = $1 AND company_id = $2`,
      [data.production_order_id, companyId]
    );
    if (!rows[0]) {
      throw new ApiError(400, 'أمر الإنتاج غير موجود');
    }
    if (['closed', 'cancelled', 'rejected'].includes(rows[0].status)) {
      throw new ApiError(400, `لا يمكن صرف أو إرجاع مواد على أمر إنتاج بحالة (${rows[0].status})`);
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
}

async function validateItems(client, companyId, items, { consumptionType, warehouseId, productionOrderId }) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ApiError(400, 'يجب إضافة بند واحد على الأقل من المواد الخام');
  }

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const lineLabel = `البند رقم (${i + 1})`;

    if (!item.product_id) {
      throw new ApiError(400, `الصنف (product_id) مطلوب في ${lineLabel}`);
    }

    const { rows: prodRows } = await client.query(
      `SELECT id, name, is_active, track_inventory, track_batches
         FROM products
        WHERE id = $1 AND company_id = $2`,
      [item.product_id, companyId]
    );
    if (!prodRows[0]) {
      throw new ApiError(400, `الصنف غير موجود في ${lineLabel}`);
    }
    if (prodRows[0].is_active === false) {
      throw new ApiError(400, `الصنف (${prodRows[0].name}) غير نشط في ${lineLabel}`);
    }

    if (item.unit_id) {
      const { rows: unitRows } = await client.query(
        `SELECT id FROM units WHERE id = $1`,
        [item.unit_id]
      );
      if (!unitRows[0]) {
        throw new ApiError(400, `وحدة القياس (unit_id) غير موجودة في ${lineLabel}`);
      }
    }

    if (item.order_material_id) {
      const { rows: pomRows } = await client.query(
        `SELECT id, production_order_id, product_id, required_quantity, issued_quantity, returned_quantity
           FROM production_order_materials
          WHERE id = $1 AND company_id = $2`,
        [item.order_material_id, companyId]
      );
      if (!pomRows[0]) {
        throw new ApiError(400, `بند مادة أمر الإنتاج (order_material_id) غير موجود في ${lineLabel}`);
      }
      if (productionOrderId && pomRows[0].production_order_id !== productionOrderId) {
        throw new ApiError(400, `بند مادة أمر الإنتاج لا يتبع نفس أمر الإنتاج في ${lineLabel}`);
      }
      if (pomRows[0].product_id !== item.product_id) {
        throw new ApiError(400, `الصنف في ${lineLabel} لا يطابق بند مادة أمر الإنتاج`);
      }

      if (consumptionType === 'return') {
        const netIssued = Number(pomRows[0].issued_quantity || 0) - Number(pomRows[0].returned_quantity || 0);
        if (Number(item.quantity) > netIssued + 0.001) {
          throw new ApiError(
            400,
            `الكمية المرتجعة (${item.quantity}) تتجاوز الكمية المصروفة المتبقية (${netIssued.toFixed(3)}) في ${lineLabel}`
          );
        }
      }
    }

    if (consumptionType === 'return' && !item.batch_id) {
      throw new ApiError(400, `رقم الدفعة (batch_id) مطلوب عند إرجاع المواد في ${lineLabel}`);
    }

    if (item.batch_id) {
      const { rows: batchRows } = await client.query(
        `SELECT id, product_id, warehouse_id, quantity
           FROM product_batches
          WHERE id = $1 AND company_id = $2`,
        [item.batch_id, companyId]
      );
      if (!batchRows[0]) {
        throw new ApiError(400, `الدفعة (batch_id) غير موجودة في ${lineLabel}`);
      }
      if (batchRows[0].product_id !== item.product_id) {
        throw new ApiError(400, `الدفعة المحددة لا تتبع نفس الصنف في ${lineLabel}`);
      }
      if (warehouseId && batchRows[0].warehouse_id !== warehouseId) {
        throw new ApiError(400, `الدفعة المحددة لا تتبع نفس المستودع في ${lineLabel}`);
      }
      if (consumptionType === 'issue' && Number(batchRows[0].quantity) < Number(item.base_quantity)) {
        throw new ApiError(
          400,
          `الرصيد المتاح في الدفعة (${batchRows[0].quantity}) أقل من الكمية المطلوبة (${item.base_quantity}) في ${lineLabel}`
        );
      }
    }
  }
}

function normalizeItems(rawItems, consumptionType) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ApiError(400, 'يجب إدخال بند واحد على الأقل في بنود المواد');
  }

  return rawItems.map((raw, index) => {
    const lineLabel = `البند رقم (${index + 1})`;
    const quantity = parsePositiveNumber(raw.quantity, `${lineLabel}.quantity`);
    const conversionFactor =
      raw.conversion_factor !== undefined && raw.conversion_factor !== null && raw.conversion_factor !== ''
        ? parsePositiveNumber(raw.conversion_factor, `${lineLabel}.conversion_factor`)
        : 1;

    const baseQuantity =
      raw.base_quantity !== undefined && raw.base_quantity !== null && raw.base_quantity !== ''
        ? parsePositiveNumber(raw.base_quantity, `${lineLabel}.base_quantity`)
        : Number((quantity * conversionFactor).toFixed(3));

    const unitCost = parseNonNegativeNumber(raw.unit_cost, `${lineLabel}.unit_cost`, 0);
    const totalCost =
      raw.total_cost !== undefined && raw.total_cost !== null && raw.total_cost !== ''
        ? parseNonNegativeNumber(raw.total_cost, `${lineLabel}.total_cost`, 0)
        : Number((baseQuantity * unitCost).toFixed(2));

    if (consumptionType === 'return' && !raw.batch_id) {
      throw new ApiError(400, `رقم الدفعة (batch_id) مطلوب عند إرجاع المواد في ${lineLabel}`);
    }

    return {
      order_material_id: raw.order_material_id || null,
      product_id: raw.product_id,
      batch_id: raw.batch_id || null,
      unit_id: raw.unit_id || null,
      conversion_factor: conversionFactor,
      quantity,
      base_quantity: baseQuantity,
      unit_cost: unitCost,
      total_cost: totalCost,
    };
  });
}

function normalizeCreatePayload(raw, userId) {
  const consumptionNumber = raw.consumption_number ? String(raw.consumption_number).trim() : '';
  if (!consumptionNumber) {
    throw new ApiError(400, 'رقم مستند الصرف/الإرجاع (consumption_number) مطلوب');
  }

  const consumptionType = raw.consumption_type || 'issue';
  if (!VALID_CONSUMPTION_TYPES.includes(consumptionType)) {
    throw new ApiError(400, `نوع المستند غير صالح: ${consumptionType}`);
  }

  const consumptionDate = normalizeDateString(raw.consumption_date, 'consumption_date');
  const items = normalizeItems(raw.items, consumptionType);

  return {
    consumption_number: consumptionNumber,
    production_order_id: raw.production_order_id,
    consumption_type: consumptionType,
    consumption_date: consumptionDate,
    warehouse_id: raw.warehouse_id,
    notes: raw.notes !== undefined ? raw.notes : null,
    created_by: raw.created_by || userId || null,
    items,
  };
}

function normalizeUpdatePayload(raw, existing) {
  const next = {};
  const nextType = raw.consumption_type !== undefined ? raw.consumption_type : existing.consumption_type;

  if (raw.consumption_type !== undefined) {
    if (!VALID_CONSUMPTION_TYPES.includes(raw.consumption_type)) {
      throw new ApiError(400, `نوع المستند غير صالح: ${raw.consumption_type}`);
    }
    next.consumption_type = raw.consumption_type;
  }

  if (raw.consumption_date !== undefined) {
    next.consumption_date = normalizeDateString(raw.consumption_date, 'consumption_date');
  }

  if (raw.warehouse_id !== undefined) {
    if (!raw.warehouse_id) {
      throw new ApiError(400, 'المستودع (warehouse_id) لا يمكن أن يكون فارغاً');
    }
    next.warehouse_id = raw.warehouse_id;
  }

  if (raw.notes !== undefined) {
    next.notes = raw.notes;
  }

  if (Array.isArray(raw.items)) {
    next.items = normalizeItems(raw.items, nextType);
  } else if (nextType === 'return' && Array.isArray(existing.items)) {
    const missingBatch = existing.items.some((it) => !it.batch_id);
    if (missingBatch) {
      throw new ApiError(400, 'جميع البنود يجب أن تحتوي على رقم دفعة (batch_id) عند التحويل إلى إرجاع');
    }
  }

  return next;
}

function mapPgError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'رقم مستند الصرف/الإرجاع موجود مسبقاً لهذه الشركة');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514') {
    return new ApiError(400, 'إحدى القيم المدخلة تخالف قيود التحقق في قاعدة البيانات');
  }
  if (err.code === 'P0001') {
    return new ApiError(400, err.message || 'تعذر إتمام عملية صرف أو إرجاع المواد الخام');
  }

  return err;
}

async function list(companyId, filters = {}) {
  return ProductionConsumption.list(companyId, filters);
}

async function getById(companyId, id) {
  const row = await ProductionConsumption.findById(companyId, id);
  if (!row) throw new ApiError(404, 'مستند صرف/إرجاع المواد غير موجود');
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
    await validateHeaderReferences(client, companyId, normalized, { isCreate: true });
    await validateItems(client, companyId, normalized.items, {
      consumptionType: normalized.consumption_type,
      warehouseId: normalized.warehouse_id,
      productionOrderId: normalized.production_order_id,
    });

    const created = await ProductionConsumption.create(companyId, normalized, client);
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

    const existing = await ProductionConsumption.findById(companyId, id, client);
    if (!existing) {
      throw new ApiError(404, 'مستند صرف/إرجاع المواد غير موجود');
    }
    if (existing.status !== 'draft') {
      throw new ApiError(400, `لا يمكن تعديل المستند وهو بحالة (${existing.status})`);
    }

    const normalized = normalizeUpdatePayload(payload, existing);
    const effectiveType = normalized.consumption_type || existing.consumption_type;
    const effectiveWarehouseId = normalized.warehouse_id || existing.warehouse_id;
    const effectiveItems = normalized.items || existing.items || [];

    await validateHeaderReferences(
      client,
      companyId,
      { ...existing, ...normalized, warehouse_id: effectiveWarehouseId },
      { isCreate: false }
    );
    await validateItems(client, companyId, effectiveItems, {
      consumptionType: effectiveType,
      warehouseId: effectiveWarehouseId,
      productionOrderId: existing.production_order_id,
    });

    const updated = await ProductionConsumption.updateDraft(companyId, id, normalized, client);
    if (!updated) {
      throw new ApiError(409, 'تعذر تحديث المستند لتغير حالته أثناء التنفيذ');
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

async function post(companyId, id, actorId = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, actorId);
    await ensureModuleEnabled(client, companyId);

    const existing = await ProductionConsumption.findById(companyId, id, client);
    if (!existing) {
      throw new ApiError(404, 'مستند صرف/إرجاع المواد غير موجود');
    }
    if (existing.status !== 'draft') {
      throw new ApiError(400, `مستند الصرف/الإرجاع مرحّل أو ملغى بالفعل (الحالة الحالية: ${existing.status})`);
    }
    if (!Array.isArray(existing.items) || existing.items.length === 0) {
      throw new ApiError(400, 'لا يمكن ترحيل مستند بدون بنود مواد');
    }

    await validateHeaderReferences(client, companyId, existing, { isCreate: false });
    await validateItems(client, companyId, existing.items, {
      consumptionType: existing.consumption_type,
      warehouseId: existing.warehouse_id,
      productionOrderId: existing.production_order_id,
    });

    const posted = await ProductionConsumption.post(companyId, id, actorId, client);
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

    const existing = await ProductionConsumption.findById(companyId, id, client);
    if (!existing) {
      throw new ApiError(404, 'مستند صرف/إرجاع المواد غير موجود');
    }
    if (existing.status === 'posted') {
      throw new ApiError(400, 'لا يمكن إلغاء مستند مرحّل مباشرة');
    }
    if (existing.status === 'cancelled') {
      throw new ApiError(400, 'المستند ملغى مسبقاً');
    }

    const cancelled = await ProductionConsumption.cancel(companyId, id, notes, client);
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

    const existing = await ProductionConsumption.findById(companyId, id, client);
    if (!existing) {
      throw new ApiError(404, 'مستند صرف/إرجاع المواد غير موجود');
    }
    if (existing.status !== 'draft') {
      throw new ApiError(400, 'يمكن حذف المستندات في حالة المسودة (draft) فقط');
    }

    await ProductionConsumption.removeDraft(companyId, id, client);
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
  VALID_CONSUMPTION_TYPES,
  VALID_STATUSES,
  list,
  getById,
  create,
  update,
  post,
  cancel,
  removeDraft,
};