// services/projects/projectService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const Project = require('../../models/Project');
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
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    throw new ApiError(400, `النسبة المئوية في (${fieldName}) يجب أن تكون بين 0 و100`);
  }
  return num;
}

function parseFiniteNumber(value, fieldName, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new ApiError(400, `القيمة في (${fieldName}) غير صالحة`);
  }
  return num;
}

function mapPgProjectError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'الرمز أو الرقم المرجعي مكرر داخل هذا المشروع أو الشركة');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو مستخدم في سجلات أخرى');
  }
  if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
    return new ApiError(400, 'التواريخ أو القيم المدخلة تخالف قيود المشروع');
  }

  const msg = err?.message || '';
  if (err.code === 'P0001' || msg.includes('not enabled')) {
    return new ApiError(400, msg || 'تعذر إتمام عملية المشروع');
  }

  return err;
}

async function ensureProjectsModuleEnabled(client, companyId) {
  const { rows } = await client.query(
    `SELECT public.fn_is_module_enabled($1, 'projects_contracting') AS enabled`,
    [companyId]
  );
  if (rows.length && rows[0]?.enabled === false) {
    throw new ApiError(403, 'وحدة المشاريع غير مفعلة لهذه الشركة');
  }
}

async function resolveDefaultCurrencyId(client, companyId, payloadCurrencyId) {
  if (payloadCurrencyId) return payloadCurrencyId;
  const { rows } = await client.query(
    `SELECT currency_id FROM companies WHERE id = $1`,
    [companyId]
  );
  return rows[0]?.currency_id || null;
}

async function list(companyId, filters = {}) {
  return Project.list(companyId, filters);
}

async function getById(companyId, id) {
  const proj = await Project.findById(companyId, id);
  if (!proj) throw new ApiError(404, 'المشروع غير موجود');
  return proj;
}

async function getFinancialSummary(companyId, filters = {}) {
  return Project.getFinancialSummaryList(companyId, filters);
}

async function create(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    if (!String(payload.name || '').trim()) {
      throw new ApiError(400, 'اسم المشروع (name) مطلوب');
    }

    const projectType = payload.project_type || 'construction';
    if (!Project.VALID_PROJECT_TYPES.includes(projectType)) {
      throw new ApiError(400, `نوع المشروع غير صالح: ${projectType}`);
    }

    const currencyId = await resolveDefaultCurrencyId(client, companyId, payload.currency_id);
    if (!currencyId) {
      throw new ApiError(400, 'العملة مطلوبة للمشروع');
    }

    if (payload.customer_id) {
      const custRes = await client.query(
        `SELECT 1 FROM customers WHERE id = $1 AND company_id = $2`,
        [payload.customer_id, companyId]
      );
      if (!custRes.rowCount) {
        throw new ApiError(400, 'العميل غير موجود في هذه الشركة');
      }
    }

    const exchangeRate =
      payload.exchange_rate !== undefined && payload.exchange_rate !== null && payload.exchange_rate !== ''
        ? parsePositiveNumber(payload.exchange_rate, 'exchange_rate')
        : 1;
    const originalContractValue = round2(
      parseNonNegativeNumber(payload.original_contract_value, 'original_contract_value', 0)
    );
    const estimatedBudgetCost = round2(
      parseNonNegativeNumber(payload.estimated_budget_cost, 'estimated_budget_cost', 0)
    );
    const advancePaymentPercent = parsePercentNumber(
      payload.advance_payment_percent,
      'advance_payment_percent',
      0
    );
    const retentionPercent = parsePercentNumber(
      payload.retention_percent,
      'retention_percent',
      10
    );
    const completionPercent = parsePercentNumber(
      payload.completion_percent,
      'completion_percent',
      0
    );

    const projectNumber = payload.project_number
      ? String(payload.project_number).trim()
      : await NumberingService.next(client, companyId, 'project', {
          prefix: 'PRJ-',
          pad: 4,
        });

    // Trigger trg_projects_ensure_cost_center ينشئ مركز تكلفة مخصصاً للمشروع تلقائياً إذا كان cost_center_id فارغاً
    const created = await Project.create(
      companyId,
      {
        project_number: projectNumber,
        name: String(payload.name).trim(),
        name_en: payload.name_en ? String(payload.name_en).trim() : null,
        project_type: projectType,
        customer_id: payload.customer_id || null,
        branch_id: payload.branch_id || null,
        cost_center_id: payload.cost_center_id || null,
        site_warehouse_id: payload.site_warehouse_id || null,
        project_manager_id: payload.project_manager_id || null,
        currency_id: currencyId,
        exchange_rate: exchangeRate,
        contract_number: payload.contract_number || null,
        contract_date: payload.contract_date || null,
        start_date: payload.start_date || null,
        expected_end_date: payload.expected_end_date || null,
        original_contract_value: originalContractValue,
        estimated_budget_cost: estimatedBudgetCost,
        advance_payment_percent: advancePaymentPercent,
        retention_percent: retentionPercent,
        completion_percent: completionPercent,
        status: 'draft',
        location: payload.location || null,
        notes: payload.notes || null,
        created_by: userId,
      },
      client
    );

    const full = await Project.findById(companyId, created.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    // console.log(' err',err);
    // console.log(' companyId',companyId);
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

async function update(companyId, userId, id, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const existing = await Project.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'المشروع غير موجود');

    if (payload.project_type !== undefined && !Project.VALID_PROJECT_TYPES.includes(payload.project_type)) {
      throw new ApiError(400, `نوع المشروع غير صالح: ${payload.project_type}`);
    }
    if (payload.status !== undefined && !Project.VALID_PROJECT_STATUSES.includes(payload.status)) {
      throw new ApiError(400, `حالة المشروع غير صالحة: ${payload.status}`);
    }
    if (payload.name !== undefined && !String(payload.name || '').trim()) {
      throw new ApiError(400, 'اسم المشروع لا يمكن أن يكون فارغاً');
    }
    if (payload.original_contract_value !== undefined) {
      parseNonNegativeNumber(payload.original_contract_value, 'original_contract_value');
    }
    if (payload.estimated_budget_cost !== undefined) {
      parseNonNegativeNumber(payload.estimated_budget_cost, 'estimated_budget_cost');
    }
    if (payload.advance_payment_percent !== undefined) {
      parsePercentNumber(payload.advance_payment_percent, 'advance_payment_percent');
    }
    if (payload.retention_percent !== undefined) {
      parsePercentNumber(payload.retention_percent, 'retention_percent');
    }
    if (payload.completion_percent !== undefined) {
      parsePercentNumber(payload.completion_percent, 'completion_percent');
    }

    const allowed = [
      'name',
      'name_en',
      'project_type',
      'customer_id',
      'branch_id',
      'site_warehouse_id',
      'project_manager_id',
      'contract_number',
      'contract_date',
      'start_date',
      'expected_end_date',
      'actual_end_date',
      'original_contract_value',
      'estimated_budget_cost',
      'advance_payment_percent',
      'retention_percent',
      'completion_percent',
      'status',
      'location',
      'notes',
    ];
    const patch = {};
    for (const k of allowed) {
      if (payload[k] !== undefined) {
        patch[k] = k === 'name' ? String(payload[k]).trim() : payload[k];
      }
    }

    if (!Object.keys(patch).length) {
      throw new ApiError(400, 'لا توجد بيانات للتحديث');
    }

    await Project.updateEditable(companyId, id, patch, client);
    const full = await Project.findById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

async function activate(companyId, userId, id) {
  return update(companyId, userId, id, { status: 'active' });
}

// ── Phases (WBS) ────────────────────────────────────────────────────────────

async function addPhase(companyId, userId, projectId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const project = await Project.lockById(companyId, projectId, client);
    if (!project) throw new ApiError(404, 'المشروع غير موجود');

    if (!String(payload.phase_code || '').trim()) {
      throw new ApiError(400, 'كود المرحلة (phase_code) مطلوب');
    }
    if (!String(payload.name || '').trim()) {
      throw new ApiError(400, 'اسم المرحلة (name) مطلوب');
    }

    const status = payload.status || 'not_started';
    if (!Project.VALID_PHASE_STATUSES.includes(status)) {
      throw new ApiError(400, `حالة المرحلة غير صالحة: ${status}`);
    }

    const created = await Project.addPhase(
      companyId,
      projectId,
      {
        parent_phase_id: payload.parent_phase_id || null,
        phase_code: String(payload.phase_code).trim(),
        name: String(payload.name).trim(),
        planned_start_date: payload.planned_start_date || null,
        planned_end_date: payload.planned_end_date || null,
        weight_percent: parsePercentNumber(payload.weight_percent, 'weight_percent', 0),
        completion_percent: parsePercentNumber(payload.completion_percent, 'completion_percent', 0),
        budget_amount: round2(parseNonNegativeNumber(payload.budget_amount, 'budget_amount', 0)),
        status,
        sort_order: Math.trunc(parseFiniteNumber(payload.sort_order, 'sort_order', 0)),
      },
      client
    );

    await client.query('COMMIT');
    return created;
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') throw new ApiError(409, 'كود المرحلة مكرر داخل هذا المشروع');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

async function updatePhase(companyId, userId, projectId, phaseId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const project = await Project.lockById(companyId, projectId, client);
    if (!project) throw new ApiError(404, 'المشروع غير موجود');

    if (payload.status !== undefined && !Project.VALID_PHASE_STATUSES.includes(payload.status)) {
      throw new ApiError(400, `حالة المرحلة غير صالحة: ${payload.status}`);
    }
    if (payload.weight_percent !== undefined) {
      parsePercentNumber(payload.weight_percent, 'weight_percent');
    }
    if (payload.completion_percent !== undefined) {
      parsePercentNumber(payload.completion_percent, 'completion_percent');
    }
    if (payload.budget_amount !== undefined) {
      parseNonNegativeNumber(payload.budget_amount, 'budget_amount');
    }

    const allowed = [
      'name',
      'planned_start_date',
      'planned_end_date',
      'weight_percent',
      'completion_percent',
      'budget_amount',
      'status',
      'sort_order',
    ];
    const patch = {};
    for (const k of allowed) {
      if (payload[k] !== undefined) {
        patch[k] = k === 'name' ? String(payload[k]).trim() : payload[k];
      }
    }

    if (!Object.keys(patch).length) {
      throw new ApiError(400, 'لا توجد حقول للتحديث');
    }

    const updated = await Project.updatePhase(companyId, projectId, phaseId, patch, client);
    if (!updated) throw new ApiError(404, 'المرحلة غير موجودة');

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

async function deletePhase(companyId, projectId, phaseId, userId = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const deleted = await Project.deletePhase(companyId, projectId, phaseId, client);
    if (!deleted) throw new ApiError(404, 'المرحلة غير موجودة');

    await client.query('COMMIT');
    return { id: phaseId, deleted: true };
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

// ── BOQ Items (جدول الكميات) ────────────────────────────────────────────────

/**
 * جلب بنود جدول الكميات (BOQ) لمشروع محدد
 */
async function listBoq(companyId, id, filters = {}) {
  try {
    const items = await Project.listBoq(companyId, id,filters);
    return items;
  } catch (err) {
    if (err.code === '23505') throw new ApiError(409, 'كود البند مكرر داخل هذا المشروع');
    throw mapPgProjectError(err);
  }
}

async function addBoqItem(companyId, userId, projectId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const project = await Project.lockById(companyId, projectId, client);
    if (!project) throw new ApiError(404, 'المشروع غير موجود');

    if (!String(payload.item_code || '').trim()) {
      throw new ApiError(400, 'كود البند (item_code) مطلوب');
    }
    if (!String(payload.description || '').trim()) {
      throw new ApiError(400, 'وصف البند (description) مطلوب');
    }

    const contractQuantity = parsePositiveNumber(payload.contract_quantity, 'contract_quantity');
    const unitPrice = round2(parseNonNegativeNumber(payload.unit_price, 'unit_price', 0));
    const estimatedUnitCost = round2(
      parseNonNegativeNumber(payload.estimated_unit_cost, 'estimated_unit_cost', 0)
    );
    const executedQuantity = parseNonNegativeNumber(
      payload.executed_quantity,
      'executed_quantity',
      0
    );

    const created = await Project.addBoqItem(
      companyId,
      projectId,
      {
        phase_id: payload.phase_id || null,
        item_code: String(payload.item_code).trim(),
        description: String(payload.description).trim(),
        product_id: payload.product_id || null,
        unit_id: payload.unit_id || null,
        unit_name: payload.unit_name || null,
        contract_quantity: contractQuantity,
        unit_price: unitPrice,
        estimated_unit_cost: estimatedUnitCost,
        executed_quantity: executedQuantity,
        sort_order: Math.trunc(parseFiniteNumber(payload.sort_order, 'sort_order', 0)),
        notes: payload.notes || null,
      },
      client
    );

    await client.query('COMMIT');
    return created;
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') throw new ApiError(409, 'كود البند مكرر داخل هذا المشروع');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

async function updateBoqItem(companyId, userId, projectId, itemId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const project = await Project.lockById(companyId, projectId, client);
    if (!project) throw new ApiError(404, 'المشروع غير موجود');

    if (payload.contract_quantity !== undefined) {
      parsePositiveNumber(payload.contract_quantity, 'contract_quantity');
    }
    if (payload.unit_price !== undefined) {
      parseNonNegativeNumber(payload.unit_price, 'unit_price');
    }
    if (payload.estimated_unit_cost !== undefined) {
      parseNonNegativeNumber(payload.estimated_unit_cost, 'estimated_unit_cost');
    }
    if (payload.executed_quantity !== undefined) {
      parseNonNegativeNumber(payload.executed_quantity, 'executed_quantity');
    }

    const allowed = [
      'phase_id',
      'description',
      'unit_id',
      'unit_name',
      'contract_quantity',
      'unit_price',
      'estimated_unit_cost',
      'executed_quantity',
      'sort_order',
      'notes',
    ];
    const patch = {};
    for (const k of allowed) {
      if (payload[k] !== undefined) {
        patch[k] = k === 'description' ? String(payload[k]).trim() : payload[k];
      }
    }

    if (!Object.keys(patch).length) {
      throw new ApiError(400, 'لا توجد حقول للتحديث');
    }

    const updated = await Project.updateBoqItem(companyId, projectId, itemId, patch, client);
    if (!updated) throw new ApiError(404, 'بند المقايسة غير موجود');

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

async function deleteBoqItem(companyId, projectId, itemId, userId = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const deleted = await Project.deleteUnbilledBoqItem(companyId, projectId, itemId, client);
    if (!deleted) throw new ApiError(400, 'البند غير موجود أو مفوتر بالفعل');

    await client.query('COMMIT');
    return { id: itemId, deleted: true };
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23503') throw new ApiError(400, 'البند مستخدم في مستخلصات أو حركات صرف');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

// ── Variation Orders (أوامر التغيير) ─────────────────────────────────────────

async function createVariationOrder(companyId, userId, projectId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const project = await Project.lockById(companyId, projectId, client);
    if (!project) throw new ApiError(404, 'المشروع غير موجود');

    if (!String(payload.title || '').trim()) {
      throw new ApiError(400, 'عنوان أمر التغيير (title) مطلوب');
    }

    const amountDelta = round2(parseFiniteNumber(payload.amount_delta, 'amount_delta', 0));
    const daysDelta = Math.trunc(parseFiniteNumber(payload.days_delta, 'days_delta', 0));

    const voNumber = payload.vo_number
      ? String(payload.vo_number).trim()
      : await NumberingService.next(client, companyId, 'variation_order', {
          prefix: 'VO-',
          pad: 4,
        });

    const created = await Project.createVariationOrder(
      companyId,
      projectId,
      {
        vo_number: voNumber,
        vo_date: payload.vo_date
          ? String(payload.vo_date).slice(0, 10)
          : new Date().toISOString().slice(0, 10),
        title: String(payload.title).trim(),
        description: payload.description || null,
        amount_delta: amountDelta,
        days_delta: daysDelta,
        status: 'draft',
        created_by: userId,
      },
      client
    );

    await client.query('COMMIT');
    return created;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

async function approveVariationOrder(companyId, userId, voId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const vo = await Project.lockVariationOrderById(companyId, voId, client);
    if (!vo) throw new ApiError(404, 'أمر التغيير غير موجود');
    if (!['draft', 'returned_for_edit'].includes(vo.status)) {
      throw new ApiError(400, `لا يمكن اعتماد أمر التغيير في حالة (${vo.status})`);
    }

    // Trigger trg_pvo_sync_project يحدّث variation_orders_value في جدول projects تلقائياً
    const updated = await Project.approveVariationOrder(companyId, userId, voId, client);

    if (Number(vo.days_delta || 0) !== 0) {
      await Project.shiftExpectedEndDate(companyId, vo.project_id, vo.days_delta, client);
    }

    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

async function submitVariationOrder(companyId, userId, voId) {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const vo = await Project.lockVariationOrderById(companyId, voId, client);
    if (!vo) throw new ApiError(404, 'أمر التغيير غير موجود');
    if (!['draft', 'returned_for_edit'].includes(vo.status)) {
      throw new ApiError(400, `لا يمكن إرسال أمر التغيير للاعتماد في حالة (${vo.status})`);
    }

    approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'project_budget',
        entity_table: 'project_variation_orders',
        entity_id: vo.id,
        document_number: vo.vo_number,
        title: `أمر تغيير: ${vo.title}`,
        amount: Math.abs(Number(vo.amount_delta || 0)),
      },
      client
    );

    if (approvalOutcome.auto_approved) {
      await Project.approveVariationOrder(companyId, userId, voId, client);
      if (Number(vo.days_delta || 0) !== 0) {
        await Project.shiftExpectedEndDate(companyId, vo.project_id, vo.days_delta, client);
      }
    }

    const refreshed = await Project.findVariationOrderById(companyId, voId, client);
    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);

    return {
      ...refreshed,
      auto_approved: approvalOutcome.auto_approved,
      approval_request: approvalOutcome.request,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

// ── Progress Logs (سجلات نسب الإنجاز) ───────────────────────────────────────

async function addProgressLog(companyId, userId, projectId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const project = await Project.lockById(companyId, projectId, client);
    if (!project) throw new ApiError(404, 'المشروع غير موجود');

    if (!String(payload.work_summary || '').trim()) {
      throw new ApiError(400, 'ملخص الأعمال (work_summary) مطلوب');
    }

    const pct = parsePercentNumber(payload.completion_percent, 'completion_percent');

    const created = await Project.addProgressLog(
      companyId,
      projectId,
      {
        phase_id: payload.phase_id || null,
        log_date: payload.log_date
          ? String(payload.log_date).slice(0, 10)
          : new Date().toISOString().slice(0, 10),
        reported_by_employee_id: payload.reported_by_employee_id || null,
        completion_percent: pct,
        work_summary: String(payload.work_summary).trim(),
        issues_and_risks: payload.issues_and_risks || null,
        photos: Array.isArray(payload.photos) ? payload.photos : [],
        update_project_completion: payload.update_project_completion !== false,
        created_by: userId,
      },
      client
    );

    await client.query('COMMIT');
    return created;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

module.exports = {
  list,
  getById,
  getFinancialSummary,
  create,
  update,
  activate,
  addPhase,
  updatePhase,
  deletePhase,
  listBoq,
  addBoqItem,
  updateBoqItem,
  deleteBoqItem,
  createVariationOrder,
  approveVariationOrder,
  submitVariationOrder,
  addProgressLog,
};