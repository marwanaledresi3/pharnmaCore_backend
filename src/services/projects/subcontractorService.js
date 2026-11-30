// services/projects/subcontractorService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const Subcontractor = require('../../models/Subcontractor');
const NumberingService = require('../numberingService');
const approvalEngine = require('../approvals/approvalEngineService');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');

function mapPgSubcontractorError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'كود مقاول الباطن أو رقم العقد/المستخلص مستخدم مسبقاً');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
    return new ApiError(400, 'التواريخ أو القيم المدخلة تخالف قيود مقاولي الباطن');
  }

  const msg = err?.message || '';
  if (
    err.code === 'P0001' ||
    msg.includes('cannot be posted') ||
    msg.includes('not enabled') ||
    msg.includes('Cannot post')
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

// ── Subcontractors ──────────────────────────────────────────────────────────

async function listSubcontractors(companyId, filters = {}) {
  return Subcontractor.listSubcontractors(companyId, filters);
}

async function createSubcontractor(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    if (!String(payload.name || '').trim()) {
      throw new ApiError(400, 'اسم مقاول الباطن (name) مطلوب');
    }

    const created = await Subcontractor.createSubcontractor(
      companyId,
      {
        code: payload.code ? String(payload.code).trim() : null,
        name: String(payload.name).trim(),
        supplier_id: payload.supplier_id || null,
        specialty: payload.specialty || null,
        tax_number: payload.tax_number || null,
        phone: payload.phone || null,
        email: payload.email || null,
        address: payload.address || null,
        is_active: payload.is_active !== undefined ? Boolean(payload.is_active) : true,
        notes: payload.notes || null,
      },
      client
    );

    await client.query('COMMIT');
    return created;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgSubcontractorError(err);
  } finally {
    client.release();
  }
}

async function updateSubcontractor(companyId, userId, id, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const existing = await Subcontractor.lockSubcontractorById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'مقاول الباطن غير موجود');

    const allowed = [
      'code',
      'name',
      'specialty',
      'tax_number',
      'phone',
      'email',
      'address',
      'is_active',
      'notes',
    ];
    const patch = {};
    for (const k of allowed) {
      if (payload[k] !== undefined) {
        if (k === 'name' && !String(payload[k] || '').trim()) {
          throw new ApiError(400, 'اسم مقاول الباطن لا يمكن أن يكون فارغاً');
        }
        patch[k] = typeof payload[k] === 'string' ? payload[k].trim() : payload[k];
      }
    }

    if (!Object.keys(patch).length) {
      throw new ApiError(400, 'لا توجد حقول للتحديث');
    }

    const updated = await Subcontractor.updateSubcontractor(companyId, id, patch, client);
    await client.query('COMMIT');
    return updated;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgSubcontractorError(err);
  } finally {
    client.release();
  }
}

// ── Subcontractor Contracts ─────────────────────────────────────────────────

async function listContracts(companyId, filters = {}) {
  return Subcontractor.listContracts(companyId, filters);
}

async function createContract(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    if (!String(payload.title || '').trim()) {
      throw new ApiError(400, 'عنوان عقد مقاول الباطن (title) مطلوب');
    }

    const projRes = await client.query(
      `SELECT currency_id FROM projects WHERE id = $1 AND company_id = $2`,
      [payload.project_id, companyId]
    );
    if (!projRes.rowCount) throw new ApiError(404, 'المشروع غير موجود');

    const sub = await Subcontractor.findSubcontractorById(companyId, payload.subcontractor_id, client);
    if (!sub) throw new ApiError(404, 'مقاول الباطن غير موجود');

    const contractNumber = await NumberingService.next(client, companyId, 'sub_contract', {
      prefix: 'SBC-',
      pad: 4,
    });

    const created = await Subcontractor.createContract(
      companyId,
      {
        project_id: payload.project_id,
        subcontractor_id: payload.subcontractor_id,
        contract_number: contractNumber,
        title: String(payload.title).trim(),
        contract_date: payload.contract_date || new Date().toISOString().slice(0, 10),
        start_date: payload.start_date || null,
        end_date: payload.end_date || null,
        currency_id: payload.currency_id || projRes.rows[0].currency_id,
        contract_value: round2(Number(payload.contract_value || 0)),
        retention_percent:
          payload.retention_percent !== undefined ? Number(payload.retention_percent) : 10,
        advance_percent: Number(payload.advance_percent || 0),
        scope_of_work: payload.scope_of_work || null,
        status: 'draft',
        created_by: userId,
      },
      client
    );

    const full = await Subcontractor.findContractById(companyId, created.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgSubcontractorError(err);
  } finally {
    client.release();
  }
}

async function activateContract(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const activated = await Subcontractor.activateDraftContract(companyId, id, client);
    if (!activated) throw new ApiError(400, 'العقد غير موجود أو ليس في حالة مسودة');

    const full = await Subcontractor.findContractById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgSubcontractorError(err);
  } finally {
    client.release();
  }
}

async function submitContract(companyId, userId, id) {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const contract = await Subcontractor.lockContractById(companyId, id, client);
    if (!contract) throw new ApiError(404, 'العقد غير موجود');
    if (contract.status !== 'draft') {
      throw new ApiError(400, `لا يمكن إرسال العقد للاعتماد في حالة (${contract.status})`);
    }

    approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'subcontractor_contract',
        entity_table: 'subcontractor_contracts',
        entity_id: contract.id,
        document_number: contract.contract_number,
        title: `عقد مقاول باطن: ${contract.title}`,
        amount: Number(contract.contract_value || 0),
        currency_id: contract.currency_id,
      },
      client
    );

    if (approvalOutcome.auto_approved) {
      await Subcontractor.markContractActive(companyId, id, client);
    }

    const updated = await Subcontractor.findContractById(companyId, id, client);
    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    return { ...updated, auto_approved: approvalOutcome.auto_approved };
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgSubcontractorError(err);
  } finally {
    client.release();
  }
}

// ── Subcontractor Bills (مستخلصات مقاولي الباطن) ─────────────────────────────

async function listBills(companyId, filters = {}) {
  return Subcontractor.listBills(companyId, filters);
}

async function getBillById(companyId, id, client = pool) {
  const bill = await Subcontractor.findBillById(companyId, id, client);
  if (!bill) throw new ApiError(404, 'مستخلص مقاول الباطن غير موجود');
  return bill;
}

async function createBill(companyId, userId, payload) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const projRes = await client.query(
      `SELECT * FROM projects WHERE id = $1 AND company_id = $2`,
      [payload.project_id, companyId]
    );
    const proj = projRes.rows[0];
    if (!proj) throw new ApiError(404, 'المشروع غير موجود');

    let contract = null;
    if (payload.contract_id) {
      contract = await Subcontractor.findContractById(companyId, payload.contract_id, client);
      if (!contract) throw new ApiError(404, 'عقد مقاول الباطن غير موجود');
    }

    const billSequence = await Subcontractor.getNextBillSequence(
      companyId,
      proj.id,
      payload.subcontractor_id,
      client
    );

    const items = payload.items;
    if (!Array.isArray(items) || items.length === 0) {
      throw new ApiError(400, 'يجب إضافة بند واحد على الأقل');
    }

    const preparedItems = [];
    let grossCurrent = 0;
    for (const it of items) {
      const curQty = Number(it.current_quantity);
      const unitPrice = Number(it.unit_price);
      if (!Number.isFinite(curQty) || curQty < 0 || !Number.isFinite(unitPrice) || unitPrice < 0) {
        throw new ApiError(400, 'الكمية أو سعر الوحدة في بنود المستخلص غير صالح');
      }
      if (!String(it.description || '').trim()) {
        throw new ApiError(400, 'وصف البند مطلوب في مستخلص مقاول الباطن');
      }
      grossCurrent = round2(grossCurrent + curQty * unitPrice);
      preparedItems.push({
        boq_item_id: it.boq_item_id || null,
        description: String(it.description).trim(),
        unit_price: unitPrice,
        previous_quantity: Number(it.previous_quantity || 0),
        current_quantity: curQty,
        notes: it.notes || null,
      });
    }

    if (grossCurrent <= 0) throw new ApiError(400, 'إجمالي المستخلص يجب أن يكون أكبر من صفر');

    const otherDeductions = round2(payload.other_deductions || 0);
    const netCost = round2(grossCurrent - otherDeductions);

    const retPct = contract ? Number(contract.retention_percent || 0) : 0;
    const advPct = contract ? Number(contract.advance_percent || 0) : 0;

    const retentionAmount =
      payload.retention_amount !== undefined && payload.retention_amount !== null
        ? round2(payload.retention_amount)
        : round2((grossCurrent * retPct) / 100);

    const advanceDeduction =
      payload.advance_deduction !== undefined && payload.advance_deduction !== null
        ? round2(payload.advance_deduction)
        : round2((grossCurrent * advPct) / 100);

    const taxRate = Number(payload.tax_rate ?? 0);
    const taxAmount = round2((Math.max(0, netCost) * taxRate) / 100);
    const netPayable = round2(netCost - retentionAmount - advanceDeduction + taxAmount);
    if (netPayable < 0) {
      throw new ApiError(400, 'صافي المستحق لمقاول الباطن لا يمكن أن يكون سالباً');
    }

    const billNumber = await NumberingService.next(client, companyId, 'sub_bill', {
      prefix: 'SBL-',
      pad: 4,
    });

    const createdBill = await Subcontractor.createBillWithItems(
      companyId,
      {
        project_id: proj.id,
        subcontractor_id: payload.subcontractor_id,
        contract_id: payload.contract_id || null,
        bill_number: billNumber,
        bill_sequence: billSequence,
        bill_date: payload.bill_date || new Date().toISOString().slice(0, 10),
        period_from: payload.period_from || null,
        period_to: payload.period_to || null,
        currency_id: payload.currency_id || contract?.currency_id || proj.currency_id,
        exchange_rate: Number(payload.exchange_rate || proj.exchange_rate || 1),
        gross_current_amount: grossCurrent,
        advance_deduction: advanceDeduction,
        retention_amount: retentionAmount,
        other_deductions: otherDeductions,
        tax_rate: taxRate,
        tax_amount: taxAmount,
        net_payable_amount: netPayable,
        status: 'draft',
        notes: payload.notes || null,
        created_by: userId,
      },
      preparedItems,
      client
    );

    const full = await getBillById(companyId, createdBill.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgSubcontractorError(err);
  } finally {
    client.release();
  }
}

async function submitBill(companyId, userId, id) {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const bill = await Subcontractor.lockBillById(companyId, id, client);
    if (!bill) throw new ApiError(404, 'مستخلص مقاول الباطن غير موجود');
    if (!['draft', 'returned_for_edit'].includes(bill.status)) {
      throw new ApiError(400, `لا يمكن إرسال المستخلص للاعتماد في حالة (${bill.status})`);
    }

    approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'subcontractor_bill',
        entity_table: 'subcontractor_bills',
        entity_id: bill.id,
        document_number: bill.bill_number,
        title: `مستخلص مقاول باطن ${bill.bill_number}`,
        amount: Number(bill.net_payable_amount || 0),
        currency_id: bill.currency_id,
      },
      client
    );

    if (approvalOutcome.auto_approved) {
      await Subcontractor.markBillApproved(companyId, id, userId, client);
    }

    const full = await getBillById(companyId, id, client);
    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    return { ...full, auto_approved: approvalOutcome.auto_approved };
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgSubcontractorError(err);
  } finally {
    client.release();
  }
}

async function postBill(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    await ensureProjectsModuleEnabled(client, companyId);

    const bill = await Subcontractor.lockBillById(companyId, id, client);
    if (!bill) throw new ApiError(404, 'مستخلص مقاول الباطن غير موجود');
    if (bill.status === 'pending_approval') {
      throw new ApiError(400, 'المستخلص بانتظار الاعتماد في مركز الموافقات');
    }

    await client.query(`SELECT public.fn_post_subcontractor_bill($1, $2)`, [id, userId]);
    const full = await getBillById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw mapPgSubcontractorError(err);
  } finally {
    client.release();
  }
}

module.exports = {
  listSubcontractors,
  createSubcontractor,
  updateSubcontractor,
  listContracts,
  createContract,
  activateContract,
  submitContract,
  listBills,
  getBillById,
  createBill,
  submitBill,
  postBill,
};