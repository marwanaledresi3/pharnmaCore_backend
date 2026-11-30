// services/workOrderService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const WorkOrder = require('../models/WorkOrder');
const NumberingService = require('./numberingService');
const approvalEngine = require('./approvals/approvalEngineService');
const { setTenantContext, round2 } = require('./treasury/treasuryHelper');

// ═══════════════════════════════════════════════════════════════
// أدوات تحقق
// ═══════════════════════════════════════════════════════════════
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
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new ApiError(400, `النسبة المئوية في (${fieldName}) يجب أن تكون بين 0 و100`);
  }
  return num;
}

function parseRating(value) {
  const rating = Number(value);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new ApiError(400, 'تقييم العميل (customer_rating) يجب أن يكون عدداً صحيحاً بين 1 و5');
  }
  return rating;
}

// ═══════════════════════════════════════════════════════════════
// تحويل أخطاء PostgreSQL
// ═══════════════════════════════════════════════════════════════
function mapPgWoError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'رقم أمر العمل أو السجل المرتبط موجود مسبقاً');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
    return new ApiError(400, 'إحدى القيم أو التواريخ المدخلة تخالف قيود قاعدة البيانات');
  }

  const msg = err?.message || '';
  if (
    err.code === 'P0001' ||
    msg.includes('not enabled') ||
    msg.includes('Insufficient stock') ||
    msg.includes('Cannot issue materials') ||
    msg.includes('must be in completed') ||
    msg.includes('already invoiced') ||
    msg.includes('not billable') ||
    msg.includes('no customer assigned') ||
    msg.includes('already ') ||
    msg.includes('Cannot post journal entry into')
  ) {
    return new ApiError(400, msg || 'تعذر إتمام عملية أمر العمل');
  }

  return err;
}

// ═══════════════════════════════════════════════════════════════
// غلاف معاملة موحّد
// ═══════════════════════════════════════════════════════════════
async function runInTx(companyId, userId, exec, { afterCommit } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    const result = await exec(client);
    await client.query('COMMIT');

    // إشعارات بعد الـ commit (لا تُفشل العملية)
    if (typeof afterCommit === 'function') {
      try { await afterCommit(result); }
      catch (e) { console.error('[workOrderService] afterCommit failed:', e.message); }
    }
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); }
    catch (e) { console.error('[workOrderService] ROLLBACK failed:', e.message); }
    throw mapPgWoError(err);
  } finally {
    client.release();
  }
}

// ═══════════════════════════════════════════════════════════════
// تحقق وحدة الخدمات
// ═══════════════════════════════════════════════════════════════
async function ensureServicesModuleEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1, 'services') AS enabled`,
    [companyId]
  );
  if (!rows[0]?.enabled) {
    throw new ApiError(403, 'وحدة الخدمات غير مفعلة لهذه الشركة');
  }
}

// ═══════════════════════════════════════════════════════════════
// تحديد العملة ونسبة الضريبة
// ═══════════════════════════════════════════════════════════════
async function resolveCurrencyAndTax(client, companyId, payload) {
  let currencyId = payload.currency_id || null;
  let contractTaxRate = 0;

  if (payload.service_contract_id) {
    const { rows } = await client.query(
      `SELECT currency_id, tax_rate
         FROM service_contracts
        WHERE id = $1 AND company_id = $2`,
      [payload.service_contract_id, companyId]
    );
    if (!rows.length) {
      throw new ApiError(400, 'عقد الخدمة غير موجود');
    }
    currencyId = currencyId || rows[0].currency_id;
    contractTaxRate = Number(rows[0].tax_rate || 0);
  }

  if (!currencyId) {
    const { rows } = await client.query(
      `SELECT currency_id FROM companies WHERE id = $1`,
      [companyId]
    );
    currencyId = rows[0]?.currency_id || null;
  }

  if (!currencyId) {
    throw new ApiError(400, 'العملة (currency_id) مطلوبة لأمر العمل');
  }

  return { currencyId, contractTaxRate };
}

// ═══════════════════════════════════════════════════════════════
// قراءة
// ═══════════════════════════════════════════════════════════════
async function list(companyId, filters = {}) {
  return WorkOrder.list(companyId, filters);
}

async function getById(companyId, id) {
  const wo = await WorkOrder.findById(companyId, id);
  if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
  return wo;
}

// ═══════════════════════════════════════════════════════════════
// إنشاء
// ═══════════════════════════════════════════════════════════════
async function create(companyId, userId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    if (!String(payload.title || '').trim()) {
      throw new ApiError(400, 'عنوان أمر العمل (title) مطلوب');
    }

    const woType = payload.work_order_type || 'service_delivery';
    if (!WorkOrder.VALID_WO_TYPES.includes(woType)) {
      throw new ApiError(400, `نوع أمر العمل غير صالح: ${woType}`);
    }

    const priority = payload.priority || 'normal';
    if (!WorkOrder.VALID_WO_PRIORITIES.includes(priority)) {
      throw new ApiError(400, `أولوية أمر العمل غير صالحة: ${priority}`);
    }

    const billingMode =
      payload.billing_mode ||
      (payload.service_contract_id ? 'covered_by_contract' : 'time_and_material');
    if (!WorkOrder.VALID_WO_BILLING_MODES.includes(billingMode)) {
      throw new ApiError(400, `نمط الفوترة غير صالح: ${billingMode}`);
    }

    const status = payload.status || 'draft';
    if (!WorkOrder.VALID_WO_STATUSES.includes(status)) {
      throw new ApiError(400, `حالة أمر العمل غير صالحة: ${status}`);
    }

    const { currencyId, contractTaxRate } = await resolveCurrencyAndTax(client, companyId, payload);

    const exchangeRate =
      payload.exchange_rate !== undefined &&
      payload.exchange_rate !== null &&
      payload.exchange_rate !== ''
        ? parsePositiveNumber(payload.exchange_rate, 'exchange_rate')
        : 1;

    const estimatedHours = parseNonNegativeNumber(payload.estimated_hours, 'estimated_hours', 0);
    const otherCost = round2(parseNonNegativeNumber(payload.other_cost, 'other_cost', 0));
    const taxRate = parsePercentNumber(payload.tax_rate, 'tax_rate', contractTaxRate);

    const billableAmount = round2(
      parseNonNegativeNumber(payload.billable_amount, 'billable_amount', 0)
    );

    const taxAmount =
      payload.tax_amount !== undefined &&
      payload.tax_amount !== null &&
      payload.tax_amount !== ''
        ? round2(parseNonNegativeNumber(payload.tax_amount, 'tax_amount', 0))
        : round2((billableAmount * taxRate) / 100);

    const woNumber = payload.work_order_number
      ? String(payload.work_order_number).trim()
      : await NumberingService.next(client, companyId, 'work_order', {
          prefix: 'WO-',
          pad: 5,
        });

    return WorkOrder.create(
      companyId,
      {
        work_order_number: woNumber,
        work_order_date: payload.work_order_date
          ? String(payload.work_order_date).slice(0, 10)
          : new Date().toISOString().slice(0, 10),
        title: String(payload.title).trim(),
        description: payload.description || null,
        work_order_type: woType,
        customer_id: payload.customer_id || null,
        service_contract_id: payload.service_contract_id || null,
        branch_id: payload.branch_id || null,
        cost_center_id: payload.cost_center_id || null,
        assigned_employee_id: payload.assigned_employee_id || null,
        currency_id: currencyId,
        exchange_rate: exchangeRate,
        priority,
        billing_mode: billingMode,
        scheduled_start_at: payload.scheduled_start_at || null,
        scheduled_end_at: payload.scheduled_end_at || null,
        estimated_hours: estimatedHours,
        other_cost: otherCost,
        billable_amount: billableAmount,
        tax_rate: taxRate,
        tax_amount: taxAmount,
        status,
        resolution_notes: payload.resolution_notes || null,
        created_by: userId,
      },
      client
    );
  });
}

// ═══════════════════════════════════════════════════════════════
// تحديث
// ═══════════════════════════════════════════════════════════════
async function update(companyId, userId, id, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const existing = await WorkOrder.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'أمر العمل غير موجود');

    if (['invoiced', 'closed', 'cancelled'].includes(existing.status)) {
      throw new ApiError(400, `لا يمكن تعديل أمر عمل في حالة (${existing.status})`);
    }

    if (
      payload.work_order_type !== undefined &&
      !WorkOrder.VALID_WO_TYPES.includes(payload.work_order_type)
    ) {
      throw new ApiError(400, `نوع أمر العمل غير صالح: ${payload.work_order_type}`);
    }
    if (
      payload.priority !== undefined &&
      !WorkOrder.VALID_WO_PRIORITIES.includes(payload.priority)
    ) {
      throw new ApiError(400, `أولوية أمر العمل غير صالحة: ${payload.priority}`);
    }
    if (
      payload.billing_mode !== undefined &&
      !WorkOrder.VALID_WO_BILLING_MODES.includes(payload.billing_mode)
    ) {
      throw new ApiError(400, `نمط الفوترة غير صالح: ${payload.billing_mode}`);
    }

    if (payload.customer_rating !== undefined && payload.customer_rating !== null) {
      parseRating(payload.customer_rating);
    }

    if (payload.estimated_hours !== undefined)
      parseNonNegativeNumber(payload.estimated_hours, 'estimated_hours');
    if (payload.other_cost !== undefined)
      parseNonNegativeNumber(payload.other_cost, 'other_cost');
    if (payload.billable_amount !== undefined)
      parseNonNegativeNumber(payload.billable_amount, 'billable_amount');
    if (payload.tax_rate !== undefined) parsePercentNumber(payload.tax_rate, 'tax_rate');

    const allowed = [
      'title',
      'description',
      'work_order_type',
      'customer_id',
      'service_contract_id',
      'branch_id',
      'cost_center_id',
      'assigned_employee_id',
      'priority',
      'billing_mode',
      'scheduled_start_at',
      'scheduled_end_at',
      'estimated_hours',
      'other_cost',
      'billable_amount',
      'tax_rate',
      'resolution_notes',
      'customer_rating',
    ];
    const patch = {};
    for (const k of allowed) {
      if (payload[k] !== undefined) patch[k] = payload[k];
    }

    if (payload.billable_amount !== undefined || payload.tax_rate !== undefined) {
      const amt =
        payload.billable_amount !== undefined
          ? parseNonNegativeNumber(payload.billable_amount, 'billable_amount', 0)
          : Number(existing.billable_amount || 0);
      const rate =
        payload.tax_rate !== undefined
          ? parsePercentNumber(payload.tax_rate, 'tax_rate', 0)
          : Number(existing.tax_rate || 0);
      patch.tax_amount = round2((amt * rate) / 100);
    }

    if (!Object.keys(patch).length) {
      throw new ApiError(400, 'لا توجد حقول للتحديث');
    }

    return WorkOrder.updateEditable(companyId, id, patch, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// إرسال للاعتماد
// ═══════════════════════════════════════════════════════════════
async function submit(companyId, userId, id) {
  let approvalOutcome = null;

  const result = await runInTx(
    companyId,
    userId,
    async (client) => {
      await ensureServicesModuleEnabled(client, companyId);

      const wo = await WorkOrder.lockById(companyId, id, client);
      if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
      if (!['draft', 'returned_for_edit'].includes(wo.status)) {
        throw new ApiError(400, `لا يمكن إرسال أمر العمل للاعتماد في حالة (${wo.status})`);
      }

      approvalOutcome = await approvalEngine.submitDocument(
        companyId,
        userId,
        {
          document_type: 'work_order',
          entity_table: 'work_orders',
          entity_id: wo.id,
          document_number: wo.work_order_number,
          title: `أمر عمل ${wo.work_order_number}: ${wo.title}`,
          amount: round2(
            Number(wo.total_billable || wo.total_actual_cost || 0) *
              Number(wo.exchange_rate || 1)
          ),
          currency_id: wo.currency_id,
          branch_id: wo.branch_id,
        },
        client
      );

      if (approvalOutcome.auto_approved) {
        await WorkOrder.transitionStatus(companyId, id, 'scheduled', { actorId: userId }, client);
      }

      return WorkOrder.findById(companyId, id, client);
    },
    {
      afterCommit: async () => {
        await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
      },
    }
  );

  return {
    ...result,
    auto_approved: approvalOutcome?.auto_approved || false,
    approval_request: approvalOutcome?.request || null,
  };
}

// ═══════════════════════════════════════════════════════════════
// تغيير الحالة
// ═══════════════════════════════════════════════════════════════
async function transitionStatus(companyId, userId, id, targetStatus, extra = {}) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    if (!WorkOrder.VALID_WO_STATUSES.includes(targetStatus)) {
      throw new ApiError(400, `حالة أمر العمل غير صالحة: ${targetStatus}`);
    }

    const wo = await WorkOrder.lockById(companyId, id, client);
    if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
    const cur = wo.status;

    if (targetStatus === 'scheduled' && cur !== 'draft') {
      throw new ApiError(400, 'يمكن جدولة أمر العمل من حالة مسودة فقط');
    }
    if (targetStatus === 'in_progress' && !['draft', 'scheduled', 'on_hold'].includes(cur)) {
      throw new ApiError(400, `لا يمكن بدء أمر العمل في حالة (${cur})`);
    }
    if (targetStatus === 'completed' && !['scheduled', 'in_progress', 'on_hold'].includes(cur)) {
      throw new ApiError(400, `لا يمكن إنهاء أمر العمل في حالة (${cur})`);
    }
    if (targetStatus === 'cancelled' && ['invoiced', 'closed', 'cancelled'].includes(cur)) {
      throw new ApiError(400, `لا يمكن إلغاء أمر عمل في حالة (${cur})`);
    }

    if (extra.customer_rating !== undefined && extra.customer_rating !== null) {
      parseRating(extra.customer_rating);
    }

    await WorkOrder.transitionStatus(
      companyId,
      id,
      targetStatus,
      {
        actorId: userId,
        resolutionNotes:
          extra.resolution_notes !== undefined ? extra.resolution_notes : undefined,
      },
      client
    );

    if (extra.customer_rating !== undefined) {
      await WorkOrder.updateEditable(
        companyId,
        id,
        { customer_rating: extra.customer_rating },
        client
      );
    }

    return WorkOrder.findById(companyId, id, client);
  });
}

// alias للتوافق
async function updateStatus(companyId, userId, id, targetStatus, extra = {}) {
  return transitionStatus(companyId, userId, id, targetStatus, extra);
}

// ═══════════════════════════════════════════════════════════════
// فوترة أمر العمل
// ═══════════════════════════════════════════════════════════════
async function invoiceWorkOrder(companyId, userId, id) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const wo = await WorkOrder.lockById(companyId, id, client);
    if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');

    const invoiceId = await WorkOrder.invoice(companyId, id, userId, client);
    const full = await WorkOrder.findById(companyId, id, client);

    return { work_order: full, invoice_id: invoiceId };
  });
}

// alias للتوافق
async function invoice(companyId, userId, id) {
  return invoiceWorkOrder(companyId, userId, id);
}

// ═══════════════════════════════════════════════════════════════
// Timesheets
// ═══════════════════════════════════════════════════════════════
async function addTimesheet(companyId, userId, workOrderId, payload, canAutoApprove = false) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const wo = await WorkOrder.lockById(companyId, workOrderId, client);
    if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
    if (['invoiced', 'closed', 'cancelled'].includes(wo.status)) {
      throw new ApiError(400, 'لا يمكن تسجيل ساعات على أمر عمل مغلق أو مفوتر');
    }

    if (!payload.employee_id) {
      throw new ApiError(400, 'الموظف (employee_id) مطلوب لسجل ساعات العمل');
    }

    const hoursWorked = parsePositiveNumber(payload.hours_worked, 'hours_worked');
    const hourlyCostRate = parseNonNegativeNumber(payload.hourly_cost_rate, 'hourly_cost_rate', 0);
    const hourlyBillRate = parseNonNegativeNumber(payload.hourly_bill_rate, 'hourly_bill_rate', 0);

    const status = payload.auto_approve && canAutoApprove ? 'approved' : 'draft';
    const { rows } = await client.query(
      `INSERT INTO work_order_timesheets (
         company_id, work_order_id, employee_id, work_date, start_time, end_time,
         hours_worked, hourly_cost_rate, hourly_bill_rate, is_billable,
         description, status, approved_by, approved_at, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [
        companyId,
        workOrderId,
        payload.employee_id,
        payload.work_date
          ? String(payload.work_date).slice(0, 10)
          : new Date().toISOString().slice(0, 10),
        payload.start_time || null,
        payload.end_time || null,
        hoursWorked,
        hourlyCostRate,
        hourlyBillRate,
        payload.is_billable !== undefined ? Boolean(payload.is_billable) : true,
        payload.description || null,
        status,
        status === 'approved' ? userId : null,
        status === 'approved' ? new Date() : null,
        userId,
      ]
    );

    const full = await WorkOrder.findById(companyId, workOrderId, client);
    return { timesheet: rows[0], work_order: full };
  });
}

async function decideTimesheet(companyId, userId, timesheetId, decision) {
  if (!['approved', 'rejected'].includes(decision)) {
    throw new ApiError(400, 'القرار يجب أن يكون approved أو rejected');
  }

  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const { rows } = await client.query(
      `UPDATE work_order_timesheets
          SET status = $1,
              approved_by = $2,
              approved_at = NOW(),
              updated_at = NOW()
        WHERE id = $3 AND company_id = $4 AND status = 'draft'
        RETURNING work_order_id`,
      [decision, userId, timesheetId, companyId]
    );
    if (!rows.length) {
      throw new ApiError(400, 'سجل الساعات غير موجود أو تمت مراجعته مسبقاً');
    }

    return WorkOrder.findById(companyId, rows[0].work_order_id, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// المواد / قطع الغيار
// ═══════════════════════════════════════════════════════════════
async function addMaterial(companyId, userId, workOrderId, payload) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const wo = await WorkOrder.lockById(companyId, workOrderId, client);
    if (!wo) throw new ApiError(404, 'أمر العمل غير موجود');
    if (['invoiced', 'closed', 'cancelled', 'rejected'].includes(wo.status)) {
      throw new ApiError(400, `لا يمكن إضافة مواد على أمر عمل في حالة (${wo.status})`);
    }

    if (!payload.product_id) throw new ApiError(400, 'الصنف (product_id) مطلوب');
    if (!payload.warehouse_id) throw new ApiError(400, 'المستودع (warehouse_id) مطلوب');

    const qty = parsePositiveNumber(payload.quantity, 'quantity');
    const conv =
      payload.conversion_factor !== undefined &&
      payload.conversion_factor !== null &&
      payload.conversion_factor !== ''
        ? parsePositiveNumber(payload.conversion_factor, 'conversion_factor')
        : 1;
    const baseQty = Math.round(qty * conv * 1000) / 1000;
    const unitBillPrice = parseNonNegativeNumber(
      payload.unit_bill_price,
      'unit_bill_price',
      0
    );

    const createdMat = await WorkOrder.addMaterial(
      companyId,
      workOrderId,
      {
        product_id: payload.product_id,
        warehouse_id: payload.warehouse_id,
        batch_id: payload.batch_id || null,
        unit_id: payload.unit_id || null,
        conversion_factor: conv,
        quantity: qty,
        base_quantity: baseQty,
        unit_bill_price: unitBillPrice,
        is_billable: payload.is_billable !== false,
        notes: payload.notes || null,
      },
      client
    );

    const shouldIssueImmediately =
      payload.auto_issue === true ||
      (!payload.save_as_draft && payload.auto_issue !== false && payload.save_as_draft === false);

    if (shouldIssueImmediately) {
      await WorkOrder.issueMaterial(companyId, createdMat.id, userId, client);
    }

    return WorkOrder.findById(companyId, workOrderId, client);
  });
}

async function issueMaterial(companyId, userId, materialId) {
  return runInTx(companyId, userId, async (client) => {
    await ensureServicesModuleEnabled(client, companyId);

    const mat = await WorkOrder.findMaterialById(companyId, materialId, client);
    if (!mat) throw new ApiError(404, 'بند المادة غير موجود');

    await WorkOrder.issueMaterial(companyId, materialId, userId, client);
    return WorkOrder.findById(companyId, mat.work_order_id, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// التصدير
// ═══════════════════════════════════════════════════════════════
module.exports = {
  list,
  getById,
  create,
  update,
  submit,
  transitionStatus,
  updateStatus, // alias
  invoiceWorkOrder,
  invoice, // alias
  addTimesheet,
  decideTimesheet,
  addMaterial,
  issueMaterial,
};