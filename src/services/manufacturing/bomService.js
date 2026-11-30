// services/manufacturing/bomService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const Bom = require('../../models/Bom');
const NumberingService = require('../numberingService');
const approvalEngine = require('../approvals/approvalEngineService');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');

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

function parsePercentNumber(value, fieldName, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0 || num >= 100) {
    throw new ApiError(400, `النسبة المئوية في (${fieldName}) يجب أن تكون بين 0 وأقل من 100`);
  }
  return num;
}

function normalizeBomItemsInput(items) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new ApiError(400, 'يجب إضافة مكون واحد على الأقل في قائمة المواد');
  }

  return items.map((item, idx) => {
    const lineLabel = `المكون رقم (${idx + 1})`;
    if (!item || !item.component_product_id) {
      throw new ApiError(400, `معرّف الصنف المكوّن (component_product_id) مطلوب في ${lineLabel}`);
    }

    const issueMethod = item.issue_method || 'manual';
    if (!Bom.VALID_ISSUE_METHODS.includes(issueMethod)) {
      throw new ApiError(400, `طريقة صرف المكوّن غير صالحة في ${lineLabel}: ${issueMethod}`);
    }

    return {
      component_product_id: item.component_product_id,
      quantity: parsePositiveNumber(item.quantity, `${lineLabel}.quantity`),
      unit_id: item.unit_id || null,
      unit: item.unit !== undefined && item.unit !== null ? String(item.unit).trim() || null : null,
      conversion_factor:
        item.conversion_factor !== undefined && item.conversion_factor !== null && item.conversion_factor !== ''
          ? parsePositiveNumber(item.conversion_factor, `${lineLabel}.conversion_factor`)
          : 1,
      scrap_percent: parsePercentNumber(item.scrap_percent, `${lineLabel}.scrap_percent`, 0),
      is_optional: Boolean(item.is_optional),
      issue_method: issueMethod,
      sort_order: item.sort_order !== undefined && item.sort_order !== null ? Number(item.sort_order) : idx,
      notes: item.notes !== undefined ? item.notes : null,
    };
  });
}

function normalizeBomOperationsInput(operations) {
  if (!Array.isArray(operations)) return [];

  return operations.map((op, idx) => {
    const opLabel = `العملية رقم (${idx + 1})`;
    if (!op || !String(op.operation_name || '').trim()) {
      throw new ApiError(400, `اسم العملية (operation_name) مطلوب في ${opLabel}`);
    }

    return {
      operation_seq:
        op.operation_seq !== undefined && op.operation_seq !== null ? Number(op.operation_seq) : idx + 1,
      operation_name: String(op.operation_name).trim(),
      work_center_id: op.work_center_id || null,
      setup_minutes: parseNonNegativeNumber(op.setup_minutes, `${opLabel}.setup_minutes`, 0),
      run_minutes_per_unit: parseNonNegativeNumber(
        op.run_minutes_per_unit,
        `${opLabel}.run_minutes_per_unit`,
        0
      ),
      labor_cost_per_hour: parseNonNegativeNumber(
        op.labor_cost_per_hour,
        `${opLabel}.labor_cost_per_hour`,
        0
      ),
      overhead_cost_per_hour: parseNonNegativeNumber(
        op.overhead_cost_per_hour,
        `${opLabel}.overhead_cost_per_hour`,
        0
      ),
      notes: op.notes !== undefined ? op.notes : null,
    };
  });
}

/**
 * فحص عدم وجود دورة هرمية متعددة المستويات في الـ BOM
 */
async function assertNoCircularBom(client, companyId, parentProductId, componentIds) {
  if (componentIds.includes(parentProductId)) {
    throw new ApiError(400, 'لا يمكن أن يكون المنتج المصنّع مكوناً داخل قائمة مواده');
  }

  const { rows } = await client.query(
    `WITH RECURSIVE sub_tree AS (
       SELECT bi.component_product_id AS prod_id
       FROM boms b
       JOIN bom_items bi ON bi.bom_id = b.id AND bi.company_id = b.company_id
       WHERE b.company_id = $1
         AND b.product_id = ANY($2::uuid[])
         AND b.status IN ('active', 'draft', 'pending_approval')
       UNION
       SELECT bi2.component_product_id
       FROM sub_tree st
       JOIN boms b2 ON b2.product_id = st.prod_id AND b2.company_id = $1
       JOIN bom_items bi2 ON bi2.bom_id = b2.id AND bi2.company_id = $1
       WHERE b2.status IN ('active', 'draft', 'pending_approval')
     )
     SELECT 1 FROM sub_tree WHERE prod_id = $3 LIMIT 1`,
    [companyId, componentIds, parentProductId]
  );

  if (rows.length > 0) {
    throw new ApiError(400, 'تم اكتشاف مرجع دائري (Circular BOM) في شجرة المكونات');
  }
}

async function validateAndSaveItems(client, companyId, bomId, parentProductId, rawItems) {
  const items = normalizeBomItemsInput(rawItems);
  const componentIds = [...new Set(items.map((i) => i.component_product_id))];

  if (componentIds.length !== items.length) {
    throw new ApiError(400, 'لا يمكن تكرار نفس الصنف المكوّن داخل قائمة المواد');
  }

  const prodRes = await client.query(
    `SELECT id, item_type, is_active
     FROM products
     WHERE company_id = $1 AND id = ANY($2::uuid[])`,
    [companyId, componentIds]
  );
  if (prodRes.rowCount !== componentIds.length) {
    throw new ApiError(400, 'أحد المنتجات المكونة غير موجود في هذه الشركة');
  }

  await assertNoCircularBom(client, companyId, parentProductId, componentIds);
  await Bom.replaceItems(companyId, bomId, items, client);
}

async function validateAndSaveOperations(client, companyId, bomId, rawOperations) {
  const operations = normalizeBomOperationsInput(rawOperations);

  for (const op of operations) {
    if (op.work_center_id) {
      const wcRes = await client.query(
        `SELECT id, is_active FROM work_centers WHERE id = $1 AND company_id = $2`,
        [op.work_center_id, companyId]
      );
      if (!wcRes.rowCount) {
        throw new ApiError(400, `مركز العمل المرتبط بالعملية (${op.operation_name}) غير موجود`);
      }
      if (wcRes.rows[0].is_active === false) {
        throw new ApiError(400, `مركز العمل المرتبط بالعملية (${op.operation_name}) غير نشط`);
      }
    }
  }

  await Bom.replaceOperations(companyId, bomId, operations, client);
}

async function validateWorkCenterId(client, companyId, workCenterId) {
  if (!workCenterId) return;
  const wcRes = await client.query(
    `SELECT id, is_active FROM work_centers WHERE id = $1 AND company_id = $2`,
    [workCenterId, companyId]
  );
  if (!wcRes.rowCount) throw new ApiError(400, 'مركز العمل الافتراضي غير موجود');
  if (wcRes.rows[0].is_active === false) throw new ApiError(400, 'مركز العمل الافتراضي غير نشط');
}

function mapPgError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'رقم قائمة المواد أو القائمة الافتراضية النشطة للمنتج موجود مسبقاً');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو مستخدم في سجلات أخرى');
  }
  if (err.code === '23514') {
    return new ApiError(400, 'إحدى القيم المدخلة تخالف قيود التحقق في قاعدة البيانات');
  }
  if (err.code === 'P0001') {
    return new ApiError(400, err.message || 'تعذر إتمام العملية على قائمة المواد');
  }

  return err;
}

async function list(companyId, filters = {}) {
  return Bom.list(companyId, filters);
}

async function getById(companyId, id) {
  const bom = await Bom.findById(companyId, id);
  if (!bom) throw new ApiError(404, 'قائمة المواد غير موجودة');
  return bom;
}

async function create(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    if (!payload.product_id) {
      throw new ApiError(400, 'المنتج الرئيسي (product_id) مطلوب');
    }

    const pRes = await client.query(
      `SELECT id, item_type, unit, base_unit_id FROM products WHERE id = $1 AND company_id = $2`,
      [payload.product_id, companyId]
    );
    if (!pRes.rowCount) throw new ApiError(400, 'المنتج الرئيسي غير موجود');
    if (pRes.rows[0].item_type === 'service') {
      throw new ApiError(400, 'لا يمكن إنشاء قائمة مواد لصنف خدمي');
    }

    if (payload.bom_type && !Bom.VALID_BOM_TYPES.includes(payload.bom_type)) {
      throw new ApiError(400, `نوع قائمة المواد غير صالح: ${payload.bom_type}`);
    }

    await validateWorkCenterId(client, companyId, payload.default_work_center_id);

    const outputQty =
      payload.output_quantity !== undefined && payload.output_quantity !== null && payload.output_quantity !== ''
        ? parsePositiveNumber(payload.output_quantity, 'output_quantity')
        : 1;
    const conversionFactor =
      payload.conversion_factor !== undefined &&
      payload.conversion_factor !== null &&
      payload.conversion_factor !== ''
        ? parsePositiveNumber(payload.conversion_factor, 'conversion_factor')
        : 1;
    const scrapPercent = parsePercentNumber(payload.scrap_percent, 'scrap_percent', 0);

    const normalizedItems = normalizeBomItemsInput(payload.items);
    const normalizedOps = Array.isArray(payload.operations)
      ? normalizeBomOperationsInput(payload.operations)
      : [];

    const bomNumber = await NumberingService.next(client, companyId, 'bom', { prefix: 'BOM-', pad: 5 });
    const version =
      payload.version !== undefined && payload.version !== null && payload.version !== ''
        ? parsePositiveNumber(payload.version, 'version')
        : await Bom.getNextVersion(companyId, payload.product_id, client);

    const created = await Bom.create(
      companyId,
      {
        bom_number: bomNumber,
        code: payload.code ? String(payload.code).trim() : bomNumber,
        name: payload.name ? String(payload.name).trim() : null,
        product_id: payload.product_id,
        variant_name: payload.variant_name ? String(payload.variant_name).trim() : null,
        version,
        output_quantity: outputQty,
        output_unit_id: payload.output_unit_id || pRes.rows[0].base_unit_id || null,
        unit: payload.unit || pRes.rows[0].unit || null,
        conversion_factor: conversionFactor,
        default_work_center_id: payload.default_work_center_id || null,
        scrap_percent: scrapPercent,
        bom_type: payload.bom_type || 'manufacture',
        status: 'draft',
        is_default: Boolean(payload.is_default),
        is_active: true,
        notes: payload.notes || null,
        created_by: userId,
        items: [],
      },
      client
    );

    await validateAndSaveItems(client, companyId, created.id, payload.product_id, normalizedItems);
    if (normalizedOps.length > 0) {
      await validateAndSaveOperations(client, companyId, created.id, normalizedOps);
    }
    await Bom.recalculateCosts(companyId, created.id, outputQty, round2, client);

    const full = await Bom.findById(companyId, created.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function update(companyId, userId, id, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const existing = await Bom.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'قائمة المواد غير موجودة');

    if (!['draft', 'returned_for_edit'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن تعديل قائمة المواد في حالة (${existing.status})`);
    }

    if (payload.bom_type !== undefined && !Bom.VALID_BOM_TYPES.includes(payload.bom_type)) {
      throw new ApiError(400, `نوع قائمة المواد غير صالح: ${payload.bom_type}`);
    }
    if (payload.output_quantity !== undefined) {
      parsePositiveNumber(payload.output_quantity, 'output_quantity');
    }
    if (payload.conversion_factor !== undefined) {
      parsePositiveNumber(payload.conversion_factor, 'conversion_factor');
    }
    if (payload.scrap_percent !== undefined) {
      parsePercentNumber(payload.scrap_percent, 'scrap_percent', 0);
    }
    if (payload.default_work_center_id) {
      await validateWorkCenterId(client, companyId, payload.default_work_center_id);
    }

    const allowed = [
      'code', 'name', 'variant_name', 'output_quantity', 'output_unit_id',
      'unit', 'conversion_factor', 'default_work_center_id', 'scrap_percent',
      'bom_type', 'is_default', 'is_active', 'notes',
    ];
    const headerPatch = {};
    for (const k of allowed) {
      if (payload[k] !== undefined) {
        headerPatch[k] = payload[k];
      }
    }

    if (Object.keys(headerPatch).length > 0) {
      await Bom.update(companyId, id, headerPatch, client);
    }

    if (payload.items !== undefined) {
      await validateAndSaveItems(client, companyId, id, existing.product_id, payload.items);
    }

    if (payload.operations !== undefined) {
      await validateAndSaveOperations(client, companyId, id, payload.operations);
    }

    const outQty =
      payload.output_quantity !== undefined ? Number(payload.output_quantity) : Number(existing.output_quantity);
    await Bom.recalculateCosts(companyId, id, outQty, round2, client);

    const full = await Bom.findById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function submit(companyId, userId, id) {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const bom = await Bom.lockById(companyId, id, client);
    if (!bom) throw new ApiError(404, 'قائمة المواد غير موجودة');
    if (!['draft', 'returned_for_edit'].includes(bom.status)) {
      throw new ApiError(400, `لا يمكن إرسال قائمة المواد للاعتماد في حالة (${bom.status})`);
    }

    approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'bom',
        entity_table: 'boms',
        entity_id: bom.id,
        document_number: bom.bom_number,
        title: bom.name || `قائمة مواد ${bom.bom_number}`,
        amount: Number(bom.estimated_total_cost || 0),
      },
      client
    );

    if (approvalOutcome.auto_approved) {
      await Bom.activate(companyId, bom.id, userId, client);
    }

    const full = await Bom.findById(companyId, id, client);
    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);

    return {
      ...full,
      auto_approved: approvalOutcome.auto_approved,
      approval_request: approvalOutcome.request,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function activate(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const bom = await Bom.lockById(companyId, id, client);
    if (!bom) throw new ApiError(404, 'قائمة المواد غير موجودة');
    if (bom.status === 'active') throw new ApiError(400, 'قائمة المواد فعالة مسبقاً');
    if (bom.status === 'pending_approval') {
      throw new ApiError(400, 'قائمة المواد قيد المراجعة في محرك الموافقات');
    }

    const full = await Bom.activate(companyId, bom.id, userId, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function archive(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const full = await Bom.archive(companyId, id, client);
    if (!full) throw new ApiError(404, 'قائمة المواد غير موجودة');

    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function setDefault(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const bom = await Bom.lockById(companyId, id, client);
    if (!bom) throw new ApiError(404, 'قائمة المواد غير موجودة');
    if (bom.status !== 'active') {
      throw new ApiError(400, 'يمكن تعيين قائمة المواد كافتراضية فقط عندما تكون في حالة active');
    }

    const full = await Bom.setDefaultForProduct(companyId, bom.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgError(err);
  } finally {
    client.release();
  }
}

async function remove(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const bom = await Bom.lockById(companyId, id, client);
    if (!bom) throw new ApiError(404, 'قائمة المواد غير موجودة');
    if (!['draft', 'rejected'].includes(bom.status)) {
      throw new ApiError(400, 'يمكن حذف قوائم المواد في حالة draft أو rejected فقط');
    }

    const used = await Bom.hasProductionOrders(companyId, id, client);
    if (used) {
      throw new ApiError(400, 'قائمة المواد مرتبطة بأوامر إنتاج؛ يمكنك أرشفتها بدلاً من حذفها');
    }

    await Bom.remove(companyId, id, client);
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
  submit,
  activate,
  archive,
  setDefault,
  remove,
};