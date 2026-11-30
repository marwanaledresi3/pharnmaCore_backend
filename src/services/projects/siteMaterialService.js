// services/projects/siteMaterialService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const ProjectMaterialIssue = require('../../models/ProjectMaterialIssue');
const NumberingService = require('../numberingService');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');

function mapPgMaterialError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'رقم مستند المواد أو السجل مكرر في هذه الشركة');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
    return new ApiError(400, 'التواريخ أو القيم المدخلة تخالف قيود مستند المواد');
  }

  const msg = err?.message || '';
  if (
    err.code === 'P0001' ||
    msg.includes('Insufficient stock') ||
    msg.includes('is already') ||
    msg.includes('batch_id is required') ||
    msg.includes('Cannot post') ||
    msg.includes('not enabled')
  ) {
    return new ApiError(400, msg);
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

async function list(companyId, filters = {}) {
  return ProjectMaterialIssue.list(companyId, filters);
}

async function getById(companyId, id, client = pool) {
  const issue = await ProjectMaterialIssue.findById(companyId, id, client);
  if (!issue) throw new ApiError(404, 'مستند صرف/مرتجع مواد الموقع غير موجود');
  return issue;
}

async function create(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const projRes = await client.query(
      `SELECT id, site_warehouse_id FROM projects WHERE id = $1 AND company_id = $2`,
      [payload.project_id, companyId]
    );
    if (!projRes.rowCount) throw new ApiError(404, 'المشروع غير موجود');

    const warehouseId = payload.warehouse_id || projRes.rows[0].site_warehouse_id;
    if (!warehouseId) throw new ApiError(400, 'يجب تحديد المستودع');

    const issueType = payload.issue_type || 'issue';
    if (!ProjectMaterialIssue.VALID_ISSUE_TYPES.includes(issueType)) {
      throw new ApiError(400, `نوع حركة المواد غير صالح: ${issueType}`);
    }

    if (!Array.isArray(payload.items) || payload.items.length === 0) {
      throw new ApiError(400, 'يجب إضافة صنف واحد على الأقل في مستند المواد');
    }

    const preparedItems = payload.items.map((it) => {
      if (!it.product_id) {
        throw new ApiError(400, 'معرّف الصنف (product_id) مطلوب في كل بند');
      }
      const qty = Number(it.quantity);
      if (!Number.isFinite(qty) || qty <= 0) {
        throw new ApiError(400, 'الكمية (quantity) يجب أن تكون أكبر من صفر');
      }
      const conv = Number(it.conversion_factor ?? 1);
      if (!Number.isFinite(conv) || conv <= 0) {
        throw new ApiError(400, 'معامل التحويل (conversion_factor) يجب أن يكون أكبر من صفر');
      }
      const unitCost = Number(it.unit_cost ?? 0);
      if (!Number.isFinite(unitCost) || unitCost < 0) {
        throw new ApiError(400, 'تكلفة الوحدة (unit_cost) لا يمكن أن تكون سالبة');
      }

      const baseQty = Math.round(qty * conv * 1000) / 1000;
      return {
        boq_item_id: it.boq_item_id || null,
        product_id: it.product_id,
        batch_id: it.batch_id || null,
        unit_id: it.unit_id || null,
        conversion_factor: conv,
        quantity: qty,
        base_quantity: baseQty,
        unit_cost: unitCost,
        total_cost: round2(baseQty * unitCost),
      };
    });

    const issueNumber = await NumberingService.next(client, companyId, 'project_mat_issue', {
      prefix: 'PMI-',
      pad: 4,
    });

    const createdIssue = await ProjectMaterialIssue.createWithItems(
      companyId,
      {
        issue_number: issueNumber,
        project_id: payload.project_id,
        phase_id: payload.phase_id || null,
        warehouse_id: warehouseId,
        issue_type: issueType,
        issue_date: payload.issue_date || new Date().toISOString().slice(0, 10),
        requested_by_emp: payload.requested_by_emp || null,
        status: 'draft',
        notes: payload.notes || null,
        created_by: userId,
      },
      preparedItems,
      client
    );

    if (payload.auto_post) {
      await client.query(`SELECT public.fn_post_project_material_issue($1, $2)`, [
        createdIssue.id,
        userId,
      ]);
    }

    const full = await getById(companyId, createdIssue.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgMaterialError(err);
  } finally {
    client.release();
  }
}

async function post(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const issue = await ProjectMaterialIssue.lockById(companyId, id, client);
    if (!issue) throw new ApiError(404, 'مستند المواد غير موجود');

    await client.query(`SELECT public.fn_post_project_material_issue($1, $2)`, [id, userId]);
    const full = await getById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgMaterialError(err);
  } finally {
    client.release();
  }
}

async function cancel(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const cancelled = await ProjectMaterialIssue.cancelDraft(companyId, id, client);
    if (!cancelled) throw new ApiError(400, 'لا يمكن إلغاء مستند مرحّل أو غير موجود');

    const full = await getById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgMaterialError(err);
  } finally {
    client.release();
  }
}

module.exports = { list, getById, create, post, cancel };