// services/journalEntryService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const JournalEntry = require('../models/JournalEntry');
const approvalEngine = require('./approvals/approvalEngineService');
const { setTenantContext } = require('./treasury/treasuryHelper');
const {
  round2,
  assertBalanced,
  validateCostCenters,
  verifyJournalEntry,
} = require('./journalHelper');

// ═══════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * التحقق من وجود مشروع نشط
 */
const assertValidProject = async (client, companyId, projectId) => {
  if (!projectId) return null;
  const projRes = await client.query(
    `SELECT id FROM projects WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
    [projectId, companyId]
  );
  if (!projRes.rowCount) {
    throw new ApiError(400, 'Project not found or inactive in this company');
  }
  return projectId;
};

/**
 * التحقق الشامل من سطور القيد
 * - 2 سطر على الأقل
 * - debit/credit >= 0
 * - لا debit و credit معاً
 * - لا سطر صفر
 * - account_id موجود ونشط وقابل للترحيل
 * - cost_center_id صالح إن وُجد
 */
const validateLines = async (client, companyId, lines) => {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new ApiError(400, `قيد محاسبي غير صالح: يجب أن يحتوي على سطرين على الأقل (المُدخل: ${lines?.length || 0})`);
  }

  const accountIds = new Set();
  const costCenterIds = new Set();

  // 1. التحقق من صحة كل سطر
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const d = Number(l.debit || 0);
    const c = Number(l.credit || 0);

    if (!l.account_id) {
      throw new ApiError(400, `قيد: السطر ${i + 1} بدون account_id`);
    }

    if (!UUID_REGEX.test(l.account_id)) {
      throw new ApiError(400, `قيد: السطر ${i + 1} يحتوي account_id غير صالح`);
    }

    if (l.cost_center_id !== undefined && l.cost_center_id !== null && l.cost_center_id !== '') {
      if (typeof l.cost_center_id !== 'string' || !UUID_REGEX.test(l.cost_center_id)) {
        throw new ApiError(400, `قيد: السطر ${i + 1} يحتوي cost_center_id غير صالح`);
      }
      costCenterIds.add(l.cost_center_id);
    }

    if (!Number.isFinite(d) || !Number.isFinite(c)) {
      throw new ApiError(400, `قيد: السطر ${i + 1} يحتوي قيمة غير رقمية`);
    }

    if (d < 0 || c < 0) {
      throw new ApiError(400, `قيد: السطر ${i + 1} يحتوي قيمة سالبة`);
    }

    if (d > 0 && c > 0) {
      throw new ApiError(400, `قيد: السطر ${i + 1} لا يمكن أن يحتوي مدين ودائن معاً`);
    }

    if (d === 0 && c === 0) {
      throw new ApiError(400, `قيد: السطر ${i + 1} صفر (يجب أن يحتوي مدين أو دائن > 0)`);
    }

    accountIds.add(l.account_id);
  }

  // 2. التحقق من التوازن
  assertBalanced(lines, 'في القيد اليدوي');

  // 3. التحقق من وجود الحسابات ونشاطها وقابليتها للترحيل
  const accountsRes = await client.query(
    `SELECT 
       id, 
       code, 
       is_active,
       EXISTS (SELECT 1 FROM chart_of_accounts WHERE parent_id = coa.id) AS has_children
     FROM chart_of_accounts coa
     WHERE company_id = $1 AND id = ANY($2)`,
    [companyId, Array.from(accountIds)]
  );

  if (accountsRes.rowCount !== accountIds.size) {
    const found = accountsRes.rows.map((r) => r.id);
    const missing = Array.from(accountIds).filter((id) => !found.includes(id));
    throw new ApiError(
      400,
      `One or more accounts not found in this company: ${missing.join(', ')}`
    );
  }

  for (const acc of accountsRes.rows) {
    if (!acc.is_active) {
      throw new ApiError(400, `Account ${acc.code} is inactive`);
    }
    if (acc.has_children) {
      throw new ApiError(400, `Account ${acc.code} is not postable (has children)`);
    }
  }

  // 4. التحقق من مراكز التكلفة
  if (costCenterIds.size > 0) {
    const ccRes = await client.query(
      `SELECT 
         id, 
         code, 
         is_active,
         is_postable,
         EXISTS (SELECT 1 FROM cost_centers WHERE parent_id = cc.id) AS has_active_children
       FROM cost_centers cc
       WHERE company_id = $1 AND id = ANY($2)`,
      [companyId, Array.from(costCenterIds)]
    );

    if (ccRes.rowCount !== costCenterIds.size) {
      const found = ccRes.rows.map((r) => r.id);
      const missing = Array.from(costCenterIds).filter((id) => !found.includes(id));
      throw new ApiError(
        400,
        `One or more cost centers not found in this company: ${missing.join(', ')}`
      );
    }

    for (const cc of ccRes.rows) {
      if (!cc.is_active || !cc.is_postable) {
        throw new ApiError(400, `Cost center ${cc.code} is inactive or non-postable`);
      }
      if (cc.has_active_children) {
        throw new ApiError(400, `Cost center ${cc.code} is a group center (has child cost centers)`);
      }
    }
  }

  return accountsRes.rows;
};

/**
 * التحقق من أن الفترة المالية لتاريخ القيد ليست locked أو closed
 */
const assertPeriodOpen = async (client, companyId, entryDate) => {
  const res = await client.query(
    `SELECT 1 FROM fiscal_years 
     WHERE company_id = $1 
       AND $2::date BETWEEN start_date AND end_date
       AND status = 'open'
     LIMIT 1`,
    [companyId, entryDate]
  );

  if (!res.rowCount) {
    throw new ApiError(
      400,
      `لا توجد سنة مالية مفتوحة للتاريخ ${entryDate}. يرجى التحقق من إعدادات السنوات المالية.`
    );
  }
};

// ═══════════════════════════════════════════════════════════════
// CREATE (إنشاء قيد يدوي)
// ═══════════════════════════════════════════════════════════════

const create = async (companyId, userId, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const projectId = await assertValidProject(client, companyId, payload.project_id || null);
    await validateLines(client, companyId, payload.lines);
    await assertPeriodOpen(client, companyId, payload.entry_date);

    const entry = await JournalEntry.create(client, companyId, {
      entry_date: payload.entry_date,
      project_id: projectId,
      description: payload.description,
      source_type: payload.source_type || 'manual',
      source_id: payload.source_id || null,
      created_by: userId,
      lines: payload.lines,
    });

    await verifyJournalEntry(client, entry.id, 'في إنشاء القيد');

    const full = await JournalEntry.findById(companyId, entry.id, client);
    await client.query('COMMIT');
    transactionStarted = false;
    return full;
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (e) { console.error('[journalEntry.create] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// UPDATE (تعديل قيد مسودة فقط)
// ═══════════════════════════════════════════════════════════════

const update = async (companyId, userId, id, payload) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    // التحقق من عدم وجود طلب اعتماد معلق
    const pendingAr = await client.query(
      `SELECT 1 FROM approval_requests
       WHERE company_id = $1 AND entity_table = 'journal_entries' AND entity_id = $2 AND status = 'pending'
       LIMIT 1`,
      [companyId, id]
    );
    if (pendingAr.rowCount) {
      throw new ApiError(400, 'لا يمكن تعديل أو حذف قيد قيد المراجعة في مركز الموافقات');
    }

    const currentRes = await client.query(
      `SELECT entry_date, project_id FROM journal_entries WHERE id = $1 AND company_id = $2`,
      [id, companyId]
    );
    if (!currentRes.rowCount) throw new ApiError(404, 'Journal entry not found');

    const effectiveDate = payload.entry_date ?? currentRes.rows[0].entry_date;
    const effectiveProjectId =
      payload.project_id !== undefined
        ? await assertValidProject(client, companyId, payload.project_id || null)
        : currentRes.rows[0].project_id || null;

    if (payload.lines !== undefined) {
      await validateLines(client, companyId, payload.lines);
    }

    await assertPeriodOpen(client, companyId, effectiveDate);

    const result = await JournalEntry.update(client, companyId, id, {
      entry_date: payload.entry_date,
      project_id: effectiveProjectId,
      description: payload.description,
      lines: payload.lines,
    });

    if (result.notFound) throw new ApiError(404, 'Journal entry not found');
    if (result.notDraft) throw new ApiError(400, 'Only draft entries can be edited');

    await verifyJournalEntry(client, id, 'في تحديث القيد');

    const full = await JournalEntry.findById(companyId, id, client);
    await client.query('COMMIT');
    transactionStarted = false;
    return full;
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (e) { console.error('[journalEntry.update] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// SUBMIT (إرسال قيد للاعتماد عبر مركز الموافقات)
// ═══════════════════════════════════════════════════════════════

const submit = async (companyId, userId, id) => {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const lockRes = await client.query(
      `SELECT * FROM journal_entries WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    const entry = lockRes.rows[0];
    if (!entry) throw new ApiError(404, 'Journal entry not found');
    if (entry.status !== 'draft') {
      throw new ApiError(400, 'Only draft journal entries can be submitted for approval');
    }

    await assertPeriodOpen(client, companyId, entry.entry_date);

    const sumRes = await client.query(
      `SELECT COALESCE(SUM(debit), 0)::numeric AS total_debit FROM journal_entry_lines WHERE journal_entry_id = $1`,
      [id]
    );
    const amount = round2(sumRes.rows[0].total_debit);

    approvalOutcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'journal_entry',
        entity_table: 'journal_entries',
        entity_id: entry.id,
        document_number: entry.entry_number_display || String(entry.entry_number),
        title: entry.description || `قيد يومية ${entry.entry_number_display || entry.entry_number}`,
        amount,
        metadata: {
          project_id: entry.project_id || null,
        },
      },
      client
    );

    const full = await JournalEntry.findById(companyId, id, client);
    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);

    return {
      ...full,
      auto_approved: approvalOutcome.auto_approved,
      approval_request: approvalOutcome.request,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// POST (ترحيل قيد)
// ═══════════════════════════════════════════════════════════════

const post = async (companyId, id, userId = null) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const lockRes = await client.query(
      `SELECT id, status, source_type, entry_date, project_id, approval_request_id, company_id
       FROM journal_entries
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    const entry = lockRes.rows[0];
    if (!entry) throw new ApiError(404, 'Journal entry not found');
    if (entry.status !== 'draft') {
      throw new ApiError(400, `Cannot post entry in status: ${entry.status}`);
    }

    await assertPeriodOpen(client, companyId, entry.entry_date);

    // إذا كان قيد يدوي، نتحقق من مركز الموافقات
    if (entry.source_type === 'manual') {
      if (entry.approval_request_id) {
        const arRes = await client.query(
          `SELECT status FROM approval_requests WHERE id = $1 AND company_id = $2`,
          [entry.approval_request_id, companyId]
        );
        const arStatus = arRes.rows[0]?.status;
        if (arStatus && arStatus !== 'approved') {
          throw new ApiError(400, `القيد اليدوي بانتظار الاعتماد في مركز الموافقات (الحالة: ${arStatus})`);
        }
      } else {
        // لا يوجد طلب اعتماد، نرسله تلقائياً
        const sumRes = await client.query(
          `SELECT COALESCE(SUM(debit), 0)::numeric AS total_debit FROM journal_entry_lines WHERE journal_entry_id = $1`,
          [id]
        );
        const approvalOutcome = await approvalEngine.submitDocument(
          companyId,
          userId,
          {
            document_type: 'journal_entry',
            entity_table: 'journal_entries',
            entity_id: entry.id,
            document_number: entry.entry_number_display || String(entry.entry_number),
            title: entry.description || `قيد يومية ${entry.entry_number_display || entry.entry_number}`,
            amount: round2(sumRes.rows[0].total_debit),
            metadata: {
              project_id: entry.project_id || null,
            },
          },
          client
        );

        if (!approvalOutcome.auto_approved) {
          await client.query('COMMIT');
          transactionStarted = false;
          await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
          return { ...entry, pending_approval: true, approval_request: approvalOutcome.request };
        }
      }
    }

    const posted = await JournalEntry.post(client, companyId, id, userId);
    if (!posted) {
      throw new ApiError(400, 'Entry not found or already posted');
    }

    await client.query('COMMIT');
    transactionStarted = false;
    return posted;
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (e) { console.error('[journalEntry.post] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// UNPOST (إلغاء ترحيل قيد)
// ═══════════════════════════════════════════════════════════════

const unpost = async (companyId, id, userId = null) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const lockRes = await client.query(
      `SELECT id, status, entry_date
       FROM journal_entries
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    const entry = lockRes.rows[0];
    if (!entry) throw new ApiError(404, 'Journal entry not found');
    if (entry.status !== 'posted') {
      throw new ApiError(400, `Cannot unpost entry in status: ${entry.status}`);
    }

    await assertPeriodOpen(client, companyId, entry.entry_date);

    const unposted = await JournalEntry.unpost(client, companyId, id, userId);
    if (!unposted) {
      throw new ApiError(400, 'Entry not found or not posted');
    }

    await client.query('COMMIT');
    transactionStarted = false;
    return unposted;
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (e) { console.error('[journalEntry.unpost] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// REMOVE (حذف قيد مسودة فقط)
// ═══════════════════════════════════════════════════════════════

const remove = async (companyId, userId, id) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const lockRes = await client.query(
      `SELECT id, status
       FROM journal_entries
       WHERE id = $1 AND company_id = $2
       FOR UPDATE`,
      [id, companyId]
    );
    const entry = lockRes.rows[0];
    if (!entry) throw new ApiError(404, 'Journal entry not found');
    if (entry.status !== 'draft') {
      throw new ApiError(400, 'Only draft entries can be deleted');
    }

    const pendingAr = await client.query(
      `SELECT 1 FROM approval_requests
       WHERE company_id = $1 AND entity_table = 'journal_entries' AND entity_id = $2 AND status = 'pending'
       LIMIT 1`,
      [companyId, id]
    );
    if (pendingAr.rowCount) {
      throw new ApiError(400, 'لا يمكن تعديل أو حذف قيد قيد المراجعة في مركز الموافقات');
    }

    await client.query(
      `DELETE FROM journal_entry_lines jel
       USING journal_entries je
       WHERE jel.journal_entry_id = je.id
         AND jel.journal_entry_id = $1
         AND je.company_id = $2`,
      [id, companyId]
    );

    const del = await client.query(
      `DELETE FROM journal_entries
       WHERE id = $1 AND company_id = $2 AND status = 'draft'
       RETURNING id`,
      [id, companyId]
    );

    if (!del.rowCount) {
      throw new ApiError(409, 'فشل الحذف — قد يكون معدّلاً من عملية أخرى');
    }

    await client.query('COMMIT');
    transactionStarted = false;
    return { id, deleted: true };
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); } catch (e) { console.error('[journalEntry.remove] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// Exports
// ═══════════════════════════════════════════════════════════════

module.exports = {
  create,
  update,
  post,
  unpost,
  remove,
  submit,
};