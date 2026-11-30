// services/manufacturing/productionOrderService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const ProductionOrder = require('../../models/ProductionOrder');
const NumberingService = require('../numberingService');
const approvalEngine = require('../approvals/approvalEngineService');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');

function mapPgManufacturingError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'رقم أمر الإنتاج أو السجل المرتبط موجود مسبقاً');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514') {
    return new ApiError(400, 'إحدى القيم المدخلة تخالف قيود التحقق في قاعدة البيانات');
  }

  const msg = err?.message || '';
  if (
    err.code === 'P0001' ||
    msg.includes('Insufficient stock') ||
    msg.includes('not enabled') ||
    msg.includes('Cannot post') ||
    msg.includes('expiry_date is required') ||
    msg.includes('failed QC') ||
    msg.includes('batch_id is required') ||
    msg.includes('Cannot regenerate')
  ) {
    return new ApiError(400, msg || 'تعذر إتمام عملية أمر الإنتاج');
  }

  return err;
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

async function lockOrder(client, companyId, id) {
  const { rows } = await client.query(
    `SELECT *
     FROM production_orders
     WHERE id = $1 AND company_id = $2
     FOR UPDATE`,
    [id, companyId]
  );
  return rows[0] || null;
}

async function list(companyId, filters = {}) {
  return ProductionOrder.list(companyId, filters);
}

async function getById(companyId, id) {
  const order = await ProductionOrder.findById(companyId, id);
  if (!order) throw new ApiError(404, 'أمر الإنتاج غير موجود');
  return order;
}

async function create(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    if (!payload.product_id) {
      throw new ApiError(400, 'المنتج (product_id) مطلوب');
    }

    const plannedQty = parsePositiveNumber(payload.planned_quantity, 'planned_quantity');
    const conversionFactor =
      payload.conversion_factor !== undefined &&
      payload.conversion_factor !== null &&
      payload.conversion_factor !== ''
        ? parsePositiveNumber(payload.conversion_factor, 'conversion_factor')
        : 1;

    const priority = payload.priority || 'normal';
    if (!ProductionOrder.VALID_PRIORITIES.includes(priority)) {
      throw new ApiError(400, `أولوية أمر الإنتاج غير صالحة: ${priority}`);
    }

    const pRes = await client.query(
      `SELECT id, item_type, base_unit_id FROM products WHERE id = $1 AND company_id = $2`,
      [payload.product_id, companyId]
    );
    if (!pRes.rowCount) throw new ApiError(400, 'المنتج غير موجود');
    if (pRes.rows[0].item_type === 'service') {
      throw new ApiError(400, 'لا يمكن إنشاء أمر إنتاج لصنف خدمي');
    }

    let bomId = payload.bom_id || null;
    if (!bomId && payload.use_default_bom !== false) {
      const defBom = await client.query(
        `SELECT id, default_work_center_id
         FROM boms
         WHERE company_id = $1 AND product_id = $2 AND status = 'active' AND is_default = TRUE
         LIMIT 1`,
        [companyId, payload.product_id]
      );
      if (defBom.rowCount) bomId = defBom.rows[0].id;
    } else if (bomId) {
      const bomCheck = await client.query(
        `SELECT id, status FROM boms WHERE id = $1 AND company_id = $2`,
        [bomId, companyId]
      );
      if (!bomCheck.rowCount) throw new ApiError(400, 'قائمة المواد غير موجودة');
    }

    const orderNumber = await NumberingService.next(client, companyId, 'production_order', {
      prefix: 'PRD-',
      pad: 5,
    });

    const created = await ProductionOrder.create(
      companyId,
      {
        order_number: orderNumber,
        order_date: payload.order_date || new Date().toISOString().slice(0, 10),
        product_id: payload.product_id,
        bom_id: bomId,
        work_center_id: payload.work_center_id || null,
        cost_center_id: payload.cost_center_id || null,
        source_warehouse_id: payload.source_warehouse_id,
        wip_warehouse_id: payload.wip_warehouse_id || null,
        target_warehouse_id: payload.target_warehouse_id,
        unit_id: payload.unit_id || pRes.rows[0].base_unit_id || null,
        conversion_factor: conversionFactor,
        planned_quantity: plannedQty,
        planned_start_date: payload.planned_start_date || null,
        planned_end_date: payload.planned_end_date || null,
        priority,
        wip_account_id: payload.wip_account_id || null,
        sales_order_id: payload.sales_order_id || null,
        notes: payload.notes || null,
        created_by: userId,
        populate_from_bom: false,
        materials: null,
      },
      client
    );

    if (Array.isArray(payload.materials) && payload.materials.length > 0) {
      const normalizedMaterials = payload.materials.map((m, i) => {
        const reqQty = parsePositiveNumber(m.required_quantity, `materials[${i}].required_quantity`);
        const mConv =
          m.conversion_factor !== undefined && m.conversion_factor !== null && m.conversion_factor !== ''
            ? parsePositiveNumber(m.conversion_factor, `materials[${i}].conversion_factor`)
            : 1;
        const uCost = parseNonNegativeNumber(m.unit_cost, `materials[${i}].unit_cost`, 0);
        return {
          product_id: m.product_id,
          warehouse_id: m.warehouse_id || payload.source_warehouse_id,
          unit_id: m.unit_id || null,
          conversion_factor: mConv,
          required_quantity: reqQty,
          unit_cost: uCost,
          total_cost: round2(reqQty * mConv * uCost),
          sort_order: i,
        };
      });
      await ProductionOrder.replaceMaterials(
        companyId,
        created.id,
        normalizedMaterials,
        payload.source_warehouse_id,
        client
      );
    } else if (bomId) {
      await ProductionOrder.populateMaterialsFromBom(companyId, created.id, client);
    }

    const full = await ProductionOrder.findById(companyId, created.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function update(companyId, userId, id, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const existing = await lockOrder(client, companyId, id);
    if (!existing) throw new ApiError(404, 'أمر الإنتاج غير موجود');
    if (!['draft', 'returned_for_edit'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن تعديل أمر الإنتاج في حالة (${existing.status})`);
    }

    if (payload.priority !== undefined && !ProductionOrder.VALID_PRIORITIES.includes(payload.priority)) {
      throw new ApiError(400, `أولوية أمر الإنتاج غير صالحة: ${payload.priority}`);
    }
    if (payload.planned_quantity !== undefined) {
      parsePositiveNumber(payload.planned_quantity, 'planned_quantity');
    }
    if (payload.conversion_factor !== undefined) {
      parsePositiveNumber(payload.conversion_factor, 'conversion_factor');
    }

    const allowed = [
      'order_date', 'bom_id', 'work_center_id', 'cost_center_id',
      'source_warehouse_id', 'wip_warehouse_id', 'target_warehouse_id',
      'unit_id', 'conversion_factor', 'planned_quantity',
      'planned_start_date', 'planned_end_date', 'priority',
      'wip_account_id', 'sales_order_id', 'notes',
    ];
    const patch = {};
    for (const k of allowed) {
      if (payload[k] !== undefined) {
        patch[k] = payload[k];
      }
    }

    if (Object.keys(patch).length > 0) {
      await ProductionOrder.updateEditable(companyId, id, patch, client);
    }

    const effectiveSourceWh =
      payload.source_warehouse_id !== undefined
        ? payload.source_warehouse_id
        : existing.source_warehouse_id;
    const effectiveBomId = payload.bom_id !== undefined ? payload.bom_id : existing.bom_id;

    if (Array.isArray(payload.materials)) {
      const normalizedMaterials = payload.materials.map((m, i) => {
        const reqQty = parsePositiveNumber(m.required_quantity, `materials[${i}].required_quantity`);
        const mConv =
          m.conversion_factor !== undefined && m.conversion_factor !== null && m.conversion_factor !== ''
            ? parsePositiveNumber(m.conversion_factor, `materials[${i}].conversion_factor`)
            : 1;
        const uCost = parseNonNegativeNumber(m.unit_cost, `materials[${i}].unit_cost`, 0);
        return {
          product_id: m.product_id,
          warehouse_id: m.warehouse_id || effectiveSourceWh,
          unit_id: m.unit_id || null,
          conversion_factor: mConv,
          required_quantity: reqQty,
          unit_cost: uCost,
          total_cost: round2(reqQty * mConv * uCost),
          sort_order: i,
        };
      });
      await ProductionOrder.replaceMaterials(
        companyId,
        id,
        normalizedMaterials,
        effectiveSourceWh,
        client
      );
    } else if (payload.repopulate_from_bom && effectiveBomId) {
      await ProductionOrder.populateMaterialsFromBom(companyId, id, client);
    }

    const full = await ProductionOrder.findById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function populateMaterials(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const existing = await lockOrder(client, companyId, id);
    if (!existing) throw new ApiError(404, 'أمر الإنتاج غير موجود');

    const res = await ProductionOrder.populateMaterialsFromBom(companyId, id, client);
    if (!res) throw new ApiError(404, 'أمر الإنتاج غير موجود');

    const full = await ProductionOrder.findById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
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

    const po = await lockOrder(client, companyId, id);
    if (!po) throw new ApiError(404, 'أمر الإنتاج غير موجود');
    if (!['draft', 'returned_for_edit'].includes(po.status)) {
      throw new ApiError(400, `لا يمكن إرسال أمر الإنتاج للاعتماد في حالة (${po.status})`);
    }

    const materials = await ProductionOrder.listMaterials(companyId, id, client);
    const estCost = materials.reduce((sum, m) => sum + Number(m.total_cost || 0), 0);

    approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'production_order',
        entity_table: 'production_orders',
        entity_id: po.id,
        document_number: po.order_number,
        title: `أمر إنتاج ${po.order_number}`,
        amount: round2(estCost),
      },
      client
    );

    if (approvalOutcome.auto_approved) {
      await ProductionOrder.transitionStatus(
        companyId,
        id,
        'approved',
        { actorId: userId },
        client
      );
    }

    const full = await ProductionOrder.findById(companyId, id, client);
    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);

    return {
      ...full,
      auto_approved: approvalOutcome.auto_approved,
      approval_request: approvalOutcome.request,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function approve(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const existing = await lockOrder(client, companyId, id);
    if (!existing) throw new ApiError(404, 'أمر الإنتاج غير موجود');
    if (existing.status !== 'draft') {
      throw new ApiError(400, `لا يمكن اعتماد أمر إنتاج في حالة (${existing.status})`);
    }

    const full = await ProductionOrder.transitionStatus(
      companyId,
      id,
      'approved',
      { actorId: userId },
      client
    );
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function release(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const existing = await lockOrder(client, companyId, id);
    if (!existing) throw new ApiError(404, 'أمر الإنتاج غير موجود');
    if (existing.status !== 'approved') {
      throw new ApiError(400, 'يجب اعتماد أمر الإنتاج أولاً قبل إطلاقه للتنفيذ (approved -> released)');
    }

    const full = await ProductionOrder.transitionStatus(
      companyId,
      id,
      'released',
      { actorId: userId },
      client
    );
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function close(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const existing = await lockOrder(client, companyId, id);
    if (!existing) throw new ApiError(404, 'أمر الإنتاج غير موجود');
    if (!['in_progress', 'completed', 'released'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن إغلاق أمر الإنتاج في حالة (${existing.status})`);
    }

    const pendingDocs = await client.query(
      `SELECT
         (SELECT COUNT(*) FROM production_consumptions WHERE production_order_id = $1 AND company_id = $2 AND status = 'draft')
         + (SELECT COUNT(*) FROM production_labor_overhead_logs WHERE production_order_id = $1 AND company_id = $2 AND status = 'draft')
         + (SELECT COUNT(*) FROM production_outputs WHERE production_order_id = $1 AND company_id = $2 AND status = 'draft') AS cnt`,
      [id, companyId]
    );
    if (Number(pendingDocs.rows[0].cnt) > 0) {
      throw new ApiError(400, 'توجد حركات مسودة (صرف/تكاليف/توريد) غير مرحلة على هذا الأمر؛ رحّلها أو ألغها قبل الإغلاق');
    }

    const full = await ProductionOrder.transitionStatus(
      companyId,
      id,
      'closed',
      { actorId: userId },
      client
    );
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function cancel(companyId, userId, id, reason = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const existing = await lockOrder(client, companyId, id);
    if (!existing) throw new ApiError(404, 'أمر الإنتاج غير موجود');
    if (['closed', 'cancelled'].includes(existing.status)) {
      throw new ApiError(400, `الأمر بالفعل في حالة (${existing.status})`);
    }

    const postedDocs = await client.query(
      `SELECT
         (SELECT COUNT(*) FROM production_consumptions WHERE production_order_id = $1 AND company_id = $2 AND status = 'posted')
         + (SELECT COUNT(*) FROM production_labor_overhead_logs WHERE production_order_id = $1 AND company_id = $2 AND status = 'posted')
         + (SELECT COUNT(*) FROM production_outputs WHERE production_order_id = $1 AND company_id = $2 AND status = 'posted') AS cnt`,
      [id, companyId]
    );
    if (Number(postedDocs.rows[0].cnt) > 0) {
      throw new ApiError(400, 'لا يمكن إلغاء أمر إنتاج عليه حركات مرحلة؛ قم بإرجاع المواد أو إغلاق الأمر');
    }

    const full = await ProductionOrder.transitionStatus(
      companyId,
      id,
      'cancelled',
      { actorId: userId, cancelReason: reason },
      client
    );
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Material Consumptions (صرف وإرجاع المواد الخام)
// ═══════════════════════════════════════════════════════════════════════════

async function createConsumption(companyId, userId, orderId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const po = await lockOrder(client, companyId, orderId);
    if (!po) throw new ApiError(404, 'أمر الإنتاج غير موجود');
    if (!['approved', 'released', 'in_progress'].includes(po.status)) {
      throw new ApiError(400, `لا يمكن تسجيل صرف/إرجاع مواد لأمر في حالة (${po.status})`);
    }

    const consNumber = await NumberingService.next(client, companyId, 'consumption', {
      prefix: 'ISS-',
      pad: 5,
    });

    const { rows } = await client.query(
      `INSERT INTO production_consumptions (
         company_id, consumption_number, production_order_id,
         consumption_type, consumption_date, warehouse_id, status, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8)
       RETURNING *`,
      [
        companyId,
        consNumber,
        orderId,
        payload.consumption_type || 'issue',
        payload.consumption_date || new Date().toISOString().slice(0, 10),
        payload.warehouse_id || po.source_warehouse_id,
        payload.notes || null,
        userId,
      ]
    );
    const cons = rows[0];

    for (const item of payload.items) {
      const qty = parsePositiveNumber(item.quantity, 'quantity');
      const conv =
        item.conversion_factor !== undefined &&
        item.conversion_factor !== null &&
        item.conversion_factor !== ''
          ? parsePositiveNumber(item.conversion_factor, 'conversion_factor')
          : 1;
      const calcBase = Math.round(qty * conv * 1000) / 1000;
      const uCost = parseNonNegativeNumber(item.unit_cost, 'unit_cost', 0);

      await client.query(
        `INSERT INTO production_consumption_items (
           company_id, consumption_id, order_material_id, product_id,
           batch_id, unit_id, conversion_factor, quantity, base_quantity, unit_cost, total_cost
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [
          companyId,
          cons.id,
          item.order_material_id || null,
          item.product_id,
          item.batch_id || null,
          item.unit_id || null,
          conv,
          qty,
          calcBase,
          uCost,
          round2(calcBase * uCost),
        ]
      );
    }

    if (payload.auto_post) {
      await client.query(`SELECT public.fn_post_production_consumption($1, $2)`, [cons.id, userId]);
    }

    const { rows: consRows } = await client.query(
      `SELECT * FROM production_consumptions WHERE id = $1 AND company_id = $2`,
      [cons.id, companyId]
    );
    await client.query('COMMIT');
    return consRows[0] || cons;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function postConsumption(companyId, userId, consumptionId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const check = await client.query(
      `SELECT id FROM production_consumptions WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [consumptionId, companyId]
    );
    if (!check.rowCount) throw new ApiError(404, 'مستند الصرف/الإرجاع غير موجود');

    await client.query(`SELECT public.fn_post_production_consumption($1, $2)`, [consumptionId, userId]);

    const { rows } = await client.query(
      `SELECT * FROM production_consumptions WHERE id = $1 AND company_id = $2`,
      [consumptionId, companyId]
    );
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function cancelConsumption(companyId, userId, consumptionId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const { rows } = await client.query(
      `UPDATE production_consumptions
          SET status = 'cancelled', updated_at = NOW()
        WHERE id = $1 AND company_id = $2 AND status = 'draft'
        RETURNING *`,
      [consumptionId, companyId]
    );
    if (!rows.length) {
      throw new ApiError(400, 'المستند غير موجود أو تم ترحيله/إلغاؤه مسبقاً');
    }
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Labor & Overhead Logs (العمالة المباشرة والمصاريف الصناعية)
// ═══════════════════════════════════════════════════════════════════════════

async function createLaborOverheadLog(companyId, userId, orderId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const po = await lockOrder(client, companyId, orderId);
    if (!po) throw new ApiError(404, 'أمر الإنتاج غير موجود');
    if (!['approved', 'released', 'in_progress'].includes(po.status)) {
      throw new ApiError(400, `لا يمكن تسجيل تكاليف لأمر إنتاج في حالة (${po.status})`);
    }

    const workCenterId = payload.work_center_id || po.work_center_id || null;
    const hours = parseNonNegativeNumber(payload.hours_worked, 'hours_worked', 0);
    let rate = parseNonNegativeNumber(payload.hourly_rate, 'hourly_rate', 0);

    if (rate === 0 && workCenterId) {
      const wcRes = await client.query(
        `SELECT hourly_labor_rate, hourly_overhead_rate
         FROM work_centers
         WHERE id = $1 AND company_id = $2`,
        [workCenterId, companyId]
      );
      if (wcRes.rowCount) {
        rate =
          payload.cost_category === 'direct_labor'
            ? Number(wcRes.rows[0].hourly_labor_rate || 0)
            : Number(wcRes.rows[0].hourly_overhead_rate || 0);
      }
    }

    const amount =
      payload.amount !== undefined && payload.amount !== null
        ? round2(parseNonNegativeNumber(payload.amount, 'amount', 0))
        : round2(hours * rate);

    if (amount <= 0) {
      throw new ApiError(400, 'يجب أن تكون قيمة التكلفة أكبر من صفر');
    }

    const { rows } = await client.query(
      `INSERT INTO production_labor_overhead_logs (
         company_id, production_order_id, work_center_id, employee_id,
         log_date, cost_category, hours_worked, hourly_rate, amount,
         offset_account_id, status, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft',$11,$12)
       RETURNING *`,
      [
        companyId,
        orderId,
        workCenterId,
        payload.employee_id || null,
        payload.log_date || new Date().toISOString().slice(0, 10),
        payload.cost_category,
        hours,
        rate,
        amount,
        payload.offset_account_id || null,
        payload.notes || null,
        userId,
      ]
    );
    const log = rows[0];

    if (payload.auto_post) {
      await client.query(`SELECT public.fn_post_production_labor_overhead($1, $2)`, [log.id, userId]);
    }

    const { rows: logRows } = await client.query(
      `SELECT * FROM production_labor_overhead_logs WHERE id = $1 AND company_id = $2`,
      [log.id, companyId]
    );
    await client.query('COMMIT');
    return logRows[0] || log;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function postLaborOverheadLog(companyId, userId, logId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const check = await client.query(
      `SELECT id FROM production_labor_overhead_logs WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [logId, companyId]
    );
    if (!check.rowCount) throw new ApiError(404, 'سجل التكلفة غير موجود');

    await client.query(`SELECT public.fn_post_production_labor_overhead($1, $2)`, [logId, userId]);

    const { rows } = await client.query(
      `SELECT * FROM production_labor_overhead_logs WHERE id = $1 AND company_id = $2`,
      [logId, companyId]
    );
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function cancelLaborOverheadLog(companyId, userId, logId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const { rows } = await client.query(
      `UPDATE production_labor_overhead_logs
          SET status = 'cancelled', updated_at = NOW()
        WHERE id = $1 AND company_id = $2 AND status = 'draft'
        RETURNING *`,
      [logId, companyId]
    );
    if (!rows.length) throw new ApiError(400, 'السجل غير موجود أو تم ترحيله/إلغاؤه مسبقاً');
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// Production Outputs (توريد المنتج التام والهالك)
// ═══════════════════════════════════════════════════════════════════════════

async function createOutput(companyId, userId, orderId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const po = await lockOrder(client, companyId, orderId);
    if (!po) throw new ApiError(404, 'أمر الإنتاج غير موجود');
    if (!['approved', 'released', 'in_progress', 'completed'].includes(po.status)) {
      throw new ApiError(400, `لا يمكن توريد إنتاج لأمر في حالة (${po.status})`);
    }

    const outNumber = await NumberingService.next(client, companyId, 'production_output', {
      prefix: 'OUT-',
      pad: 5,
    });

    const qty = parsePositiveNumber(payload.quantity, 'quantity');
    const conv =
      payload.conversion_factor !== undefined &&
      payload.conversion_factor !== null &&
      payload.conversion_factor !== ''
        ? parsePositiveNumber(payload.conversion_factor, 'conversion_factor')
        : Number(po.conversion_factor || 1);
    const baseQty = Math.round(qty * conv * 1000) / 1000;
    const unitCost = parseNonNegativeNumber(payload.unit_cost, 'unit_cost', 0);
    const qcStatus = payload.requires_qc ? 'pending' : payload.qc_status || 'not_required';

    const { rows } = await client.query(
      `INSERT INTO production_outputs (
         company_id, output_number, production_order_id, output_type, output_date,
         product_id, warehouse_id, batch_number, expiry_date,
         unit_id, conversion_factor, quantity, base_quantity,
         unit_cost, total_cost, qc_status, status, notes, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'draft',$17,$18)
       RETURNING *`,
      [
        companyId,
        outNumber,
        orderId,
        payload.output_type || 'finished_good',
        payload.output_date || new Date().toISOString().slice(0, 10),
        payload.product_id || po.product_id,
        payload.warehouse_id || po.target_warehouse_id,
        payload.batch_number || null,
        payload.expiry_date || null,
        payload.unit_id || po.unit_id || null,
        conv,
        qty,
        baseQty,
        unitCost,
        round2(baseQty * unitCost),
        qcStatus,
        payload.notes || null,
        userId,
      ]
    );
    const out = rows[0];

    if (payload.auto_post && qcStatus !== 'pending' && qcStatus !== 'failed') {
      await client.query(`SELECT public.fn_post_production_output($1, $2)`, [out.id, userId]);
    }

    const { rows: outRows } = await client.query(
      `SELECT * FROM production_outputs WHERE id = $1 AND company_id = $2`,
      [out.id, companyId]
    );
    await client.query('COMMIT');
    return outRows[0] || out;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function postOutput(companyId, userId, outputId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const check = await client.query(
      `SELECT id, qc_status FROM production_outputs WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [outputId, companyId]
    );
    if (!check.rowCount) throw new ApiError(404, 'مستند التوريد غير موجود');
    if (check.rows[0].qc_status === 'pending') {
      throw new ApiError(400, 'لا يمكن ترحيل هذا التوريد قبل إتمام فحص الجودة (qc_status = pending)');
    }

    await client.query(`SELECT public.fn_post_production_output($1, $2)`, [outputId, userId]);

    const { rows } = await client.query(
      `SELECT * FROM production_outputs WHERE id = $1 AND company_id = $2`,
      [outputId, companyId]
    );
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function cancelOutput(companyId, userId, outputId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const { rows } = await client.query(
      `UPDATE production_outputs
          SET status = 'cancelled', updated_at = NOW()
        WHERE id = $1 AND company_id = $2 AND status = 'draft'
        RETURNING *`,
      [outputId, companyId]
    );
    if (!rows.length) throw new ApiError(400, 'مستند التوريد غير موجود أو تم ترحيله/إلغاؤه مسبقاً');
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgManufacturingError(err);
  } finally {
    client.release();
  }
}

async function getManufacturingSummary(companyId, { date_from, date_to } = {}) {
  const params = [companyId];
  const dateConds = [];
  if (date_from) {
    params.push(date_from);
    dateConds.push(`order_date >= $${params.length}`);
  }
  if (date_to) {
    params.push(date_to);
    dateConds.push(`order_date <= $${params.length}`);
  }
  const dateFilter = dateConds.length ? `AND ${dateConds.join(' AND ')}` : '';

  const { rows } = await pool.query(
    `SELECT
       COUNT(*)::int AS total_orders,
       COUNT(*) FILTER (WHERE status IN ('approved', 'released', 'in_progress'))::int AS active_orders,
       COUNT(*) FILTER (WHERE status IN ('completed', 'closed'))::int AS completed_orders,
       COALESCE(SUM(planned_quantity), 0)::numeric AS total_planned_qty,
       COALESCE(SUM(produced_quantity), 0)::numeric AS total_produced_qty,
       COALESCE(SUM(scrap_quantity), 0)::numeric AS total_scrap_qty,
       COALESCE(SUM(actual_material_cost), 0)::numeric AS total_material_cost,
       COALESCE(SUM(actual_labor_cost), 0)::numeric AS total_labor_cost,
       COALESCE(SUM(actual_overhead_cost), 0)::numeric AS total_overhead_cost,
       COALESCE(SUM(total_production_cost), 0)::numeric AS total_production_cost
     FROM production_orders
     WHERE company_id = $1 ${dateFilter}`,
    params
  );
  return rows[0];
}

module.exports = {
  list,
  getById,
  create,
  update,
  populateMaterials,
  submit,
  approve,
  release,
  close,
  cancel,
  createConsumption,
  postConsumption,
  cancelConsumption,
  createLaborOverheadLog,
  postLaborOverheadLog,
  cancelLaborOverheadLog,
  createOutput,
  postOutput,
  cancelOutput,
  getManufacturingSummary,
};