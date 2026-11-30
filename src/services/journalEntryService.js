// services/journalEntryService.js
const { pool } = require('../config/pool');
const JournalEntry = require('../models/JournalEntry');
const { VALID_SOURCE_TYPES } = JournalEntry;
const ApiError = require('../errors/ApiError');
const {
  round2,
  assertBalanced,
  assertOpenAccountingPeriod,
  verifyJournalEntry,
} = require('./journalHelper');
const approvalEngine = require('./approvals/approvalEngineService');
const { setTenantContext } = require('./treasury/treasuryHelper');

// ═══════════════════════════════════════════════════════════════
// التحقق من السطور ومراكز التكلفة والفترات المالية والمشاريع
// ═══════════════════════════════════════════════════════════════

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
 * تحقق شامل من السطور:
 *  1. 2 سطر على الأقل
 *  2. debit/credit >= 0
 *  3. لا debit و credit معاً
 *  4. لا سطر صفر
 *  5. التوازن (assertBalanced)
 *  6. كل حساب موجود + نشط + postable (بدون أطفال)
 *  7. أي cost_center_id في السطور يتبع نفس الشركة + نشط + postable + بدون أبناء نشطين
 */
const validateLines = async (client, companyId, lines) => {
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new ApiError(400, 'At least 2 lines are required');
  }

  const accountIds = new Set();
  const costCenterIds = new Set();

  for (const line of lines) {
    if (!line.account_id) {
      throw new ApiError(400, 'account_id is required on every line');
    }
    accountIds.add(line.account_id);

    if (line.cost_center_id) {
      costCenterIds.add(line.cost_center_id);
    }

    const debit = Number(line.debit || 0);
    const credit = Number(line.credit || 0);

    if (!Number.isFinite(debit) || !Number.isFinite(credit)) {
      throw new ApiError(400, 'Debit/credit must be valid numbers');
    }
    if (debit < 0 || credit < 0) {
      throw new ApiError(400, 'Debit/credit must be >= 0');
    }
    if (debit > 0 && credit > 0) {
      throw new ApiError(400, 'A line cannot have both debit and credit');
    }
    if (debit === 0 && credit === 0) {
      throw new ApiError(400, 'A line must have either debit or credit > 0');
    }
  }

  assertBalanced(lines, 'في القيد');

  const accountsRes = await client.query(
    `SELECT
       a.id, a.code, a.is_active, a.account_type,
       EXISTS (
         SELECT 1 FROM chart_of_accounts c WHERE c.parent_id = a.id AND c.company_id = a.company_id
       ) AS has_children
     FROM chart_of_accounts a
     WHERE a.company_id = $1 AND a.id = ANY($2::uuid[])`,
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

  if (costCenterIds.size > 0) {
    const ccRes = await client.query(
      `SELECT
         cc.id,
         cc.code,
         cc.is_active,
         cc.is_postable,
         EXISTS (
           SELECT 1 FROM cost_centers child
            WHERE child.parent_id = cc.id AND child.company_id = cc.company_id AND child.is_active = true
         ) AS has_active_children
       FROM cost_centers cc
       WHERE cc.company_id = $1 AND cc.id = ANY($2::uuid[])`,
      [companyId, Array.from(costCenterIds)]
    );

    if (ccRes.rowCount !== costCenterIds.size) {
      const foundCc = ccRes.rows.map((r) => r.id);
      const missingCc = Array.from(costCenterIds).filter((id) => !foundCc.includes(id));
      throw new ApiError(
        400,
        `One or more cost centers not found in this company: ${missingCc.join(', ')}`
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
 * يتحقق من أن الفترة المالية لتاريخ القيد ليست locked أو closed قبل الترحيل/إلغاء الترحيل.
 */
const assertPeriodOpen = async (client, companyId, entryDate) => {
  await assertOpenAccountingPeriod(client, companyId, entryDate, 'للقيد المحاسبي');
};

// ═══════════════════════════════════════════════════════════════
// CREATE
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
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[journalEntry.create] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// SUBMIT FOR APPROVAL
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
// UPDATE (draft فقط)
// ═══════════════════════════════════════════════════════════════

const update = async (companyId, id, payload, userId = null) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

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
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[journalEntry.update] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// POST (ترحيل)
// ═══════════════════════════════════════════════════════════════

const post = async (companyId, id, userId) => {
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

    await verifyJournalEntry(client, id, 'قبل الترحيل');

    if (entry.source_type && !VALID_SOURCE_TYPES.includes(entry.source_type)) {
      throw new ApiError(
        400,
        `Invalid source_type: '${entry.source_type}'. Allowed: ${VALID_SOURCE_TYPES.join(', ')}`
      );
    }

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
          return {
            id,
            status: 'pending_approval',
            pending_approval: true,
            approval_request: approvalOutcome.request,
          };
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
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[journalEntry.post] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// UNPOST (إلغاء الترحيل)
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

    const result = await JournalEntry.unpost(client, companyId, id);
    if (!result) {
      throw new ApiError(400, 'Entry not found or not posted');
    }

    await client.query('COMMIT');
    transactionStarted = false;
    return result;
  } catch (err) {
    if (transactionStarted) {
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[journalEntry.unpost] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// DELETE (draft فقط)
// ═══════════════════════════════════════════════════════════════

const remove = async (companyId, id, userId = null) => {
  const client = await pool.connect();
  let transactionStarted = false;
  try {
    await client.query('BEGIN');
    transactionStarted = true;
    await setTenantContext(client, companyId, userId);

    const lockRes = await client.query(
      `SELECT id, status FROM journal_entries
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
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[journalEntry.remove] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
};

module.exports = { create, update, post, unpost, remove, submit };