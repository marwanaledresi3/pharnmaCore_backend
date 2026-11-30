// services/projects/claimService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const ProgressClaim = require('../../models/ProgressClaim');
const NumberingService = require('../numberingService');
const approvalEngine = require('../approvals/approvalEngineService');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');

function mapPgProjectError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'رقم المستخلص أو السجل مكرر في هذه الشركة');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
    return new ApiError(400, 'التواريخ أو القيم المدخلة تخالف قيود المستخلص');
  }

  const msg = err?.message || '';
  if (
    err.code === 'P0001' ||
    msg.includes('not enabled') ||
    msg.includes('cannot be posted') ||
    msg.includes('must be greater than 0') ||
    msg.includes('cannot be negative') ||
    msg.includes('Cannot post journal entry into')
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
  return ProgressClaim.list(companyId, filters);
}

async function getById(companyId, id, client = pool) {
  const claim = await ProgressClaim.findById(companyId, id, client);
  if (!claim) throw new ApiError(404, 'المستخلص غير موجود');
  return claim;
}

async function create(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const projRes = await client.query(
      `SELECT * FROM projects WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [payload.project_id, companyId]
    );
    const proj = projRes.rows[0];
    if (!proj) throw new ApiError(404, 'المشروع غير موجود');

    const customerId = payload.customer_id || proj.customer_id;
    if (!customerId) throw new ApiError(400, 'يجب ربط المشروع بعميل أو تحديد customer_id');

    const claimType = payload.claim_type || 'interim';
    if (!ProgressClaim.VALID_CLAIM_TYPES.includes(claimType)) {
      throw new ApiError(400, `نوع المستخلص غير صالح: ${claimType}`);
    }

    const { nextSequence, previousClaimsAmount: rawPrevAmount } =
      await ProgressClaim.getNextSequenceAndPreviousAmount(companyId, proj.id, client);
    const previousClaimsAmount = round2(rawPrevAmount);

    const items = payload.items;
    if (!Array.isArray(items) || items.length === 0) {
      throw new ApiError(400, 'يجب إضافة بند واحد على الأقل في المستخلص');
    }

    const preparedItems = [];
    let grossCurrent = 0;

    for (const it of items) {
      let unitPrice = Number(it.unit_price ?? 0);
      let description = it.description;
      let prevQty = Number(it.previous_quantity ?? 0);

      if (it.boq_item_id) {
        const boqRes = await client.query(
          `SELECT * FROM project_boq_items WHERE id = $1 AND project_id = $2 AND company_id = $3`,
          [it.boq_item_id, proj.id, companyId]
        );
        const boq = boqRes.rows[0];
        if (!boq) throw new ApiError(400, 'أحد بنود المقايسة (BOQ) غير موجود في هذا المشروع');
        if (it.unit_price === undefined) unitPrice = Number(boq.unit_price);
        if (!description) description = boq.description;
        if (it.previous_quantity === undefined) prevQty = Number(boq.billed_quantity || 0);
      }

      const curQty = Number(it.current_quantity);
      if (!Number.isFinite(curQty) || curQty < 0) {
        throw new ApiError(400, 'الكمية الحالية في بند المستخلص غير صالحة');
      }
      if (!Number.isFinite(unitPrice) || unitPrice < 0) {
        throw new ApiError(400, 'سعر الوحدة في بند المستخلص غير صالح');
      }

      const lineAmt = round2(curQty * unitPrice);
      grossCurrent = round2(grossCurrent + lineAmt);

      preparedItems.push({
        boq_item_id: it.boq_item_id || null,
        description: description ? String(description).trim() : 'أعمال منفذة',
        unit_price: unitPrice,
        previous_quantity: Number.isFinite(prevQty) ? prevQty : 0,
        current_quantity: curQty,
        completion_percent: Number(it.completion_percent || 0),
        notes: it.notes || null,
      });
    }

    if (grossCurrent <= 0) {
      throw new ApiError(400, 'إجمالي الأعمال الحالية للمستخلص يجب أن يكون أكبر من صفر');
    }

    const grossCumulative = round2(previousClaimsAmount + grossCurrent);
    const otherDeductions = round2(payload.other_deductions || 0);
    const earned = round2(grossCurrent - otherDeductions);

    const retentionAmount =
      payload.retention_amount !== undefined && payload.retention_amount !== null
        ? round2(payload.retention_amount)
        : round2((grossCurrent * Number(proj.retention_percent || 0)) / 100);

    const advanceDeduction =
      payload.advance_deduction !== undefined && payload.advance_deduction !== null
        ? round2(payload.advance_deduction)
        : round2((grossCurrent * Number(proj.advance_payment_percent || 0)) / 100);

    const taxRate = Number(payload.tax_rate ?? 0);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      throw new ApiError(400, 'نسبة الضريبة (tax_rate) يجب أن تكون بين 0 و100');
    }

    const taxAmount = round2((Math.max(0, earned) * taxRate) / 100);
    const netReceivable = round2(earned - retentionAmount - advanceDeduction + taxAmount);

    if (netReceivable < 0) {
      throw new ApiError(400, 'صافي المستخلص المستحق لا يمكن أن يكون سالباً');
    }

    const claimNumber = await NumberingService.next(client, companyId, 'progress_claim', {
      prefix: 'CLM-',
      pad: 4,
    });

    const createdClaim = await ProgressClaim.createWithItems(
      companyId,
      {
        project_id: proj.id,
        claim_number: claimNumber,
        claim_sequence: nextSequence,
        claim_type: claimType,
        claim_date: payload.claim_date || new Date().toISOString().slice(0, 10),
        period_from: payload.period_from || null,
        period_to: payload.period_to || null,
        customer_id: customerId,
        currency_id: payload.currency_id || proj.currency_id,
        exchange_rate: Number(payload.exchange_rate || proj.exchange_rate || 1),
        gross_cumulative_amount: grossCumulative,
        previous_claims_amount: previousClaimsAmount,
        gross_current_amount: grossCurrent,
        advance_deduction: advanceDeduction,
        retention_amount: retentionAmount,
        other_deductions: otherDeductions,
        tax_rate: taxRate,
        tax_amount: taxAmount,
        net_receivable_amount: netReceivable,
        status: 'draft',
        notes: payload.notes || null,
        created_by: userId,
      },
      preparedItems,
      client
    );

    const full = await getById(companyId, createdClaim.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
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
    await ensureProjectsModuleEnabled(client, companyId);

    const claim = await ProgressClaim.lockById(companyId, id, client);
    if (!claim) throw new ApiError(404, 'المستخلص غير موجود');
    if (!['draft', 'returned_for_edit'].includes(claim.status)) {
      throw new ApiError(400, `لا يمكن إرسال المستخلص للاعتماد في حالة (${claim.status})`);
    }

    approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'progress_claim',
        entity_table: 'progress_claims',
        entity_id: claim.id,
        document_number: claim.claim_number,
        title: `مستخلص عميل رقم ${claim.claim_number}`,
        amount: Number(claim.net_receivable_amount || 0),
        currency_id: claim.currency_id,
      },
      client
    );

    if (approvalOutcome.auto_approved) {
      await ProgressClaim.markApproved(companyId, id, userId, client);
    }

    const full = await getById(companyId, id, client);
    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    return {
      ...full,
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

async function post(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const claim = await ProgressClaim.lockById(companyId, id, client);
    if (!claim) throw new ApiError(404, 'المستخلص غير موجود');
    if (claim.status === 'pending_approval') {
      throw new ApiError(400, 'المستخلص بانتظار الاعتماد في مركز الموافقات');
    }

    await client.query(`SELECT public.fn_post_progress_claim($1, $2)`, [id, userId]);
    const full = await getById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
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

    const cancelled = await ProgressClaim.cancelEditable(companyId, id, client);
    if (!cancelled) throw new ApiError(400, 'لا يمكن إلغاء مستخلص مرحّل أو غير موجود');

    const full = await getById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgProjectError(err);
  } finally {
    client.release();
  }
}

module.exports = { list, getById, create, submit, post, cancel };