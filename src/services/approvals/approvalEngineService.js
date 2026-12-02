// services/approvals/approvalEngineService.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const ApprovalWorkflow = require('../../models/ApprovalWorkflow');
const ApprovalRequest = require('../../models/ApprovalRequest');
const Notification = require('../../models/Notification');
const NumberingService = require('../numberingService');
const settingsService = require('../settingsService');
const { withTenantTx, setTenantContext } = require('../treasury/treasuryHelper');
const { pickMatchingWorkflow } = require('./approvalConditionEvaluator');
const { resolveStepApprover } = require('./approvalApproverResolver');

// قائمة بيضاء للجداول المربوطة بمحرك الموافقات لضمان أمان التحديث التلقائي
const ENTITY_SYNC_TABLES = new Set([
  'purchase_orders',
  'sales_orders',
  'invoices',
  'expenses',
  'payments',
  'cash_transfers',
  'cash_register_shifts',
  'stock_adjustments',
  'notes',
  'returns',
  'payroll_runs',
  'leave_requests',
  'employee_advances',
  'custom_approval_requests',
  'boms',
  'production_orders',
  'service_contracts',
  'work_orders',
  'projects',
  'project_budgets',
  'project_variation_orders',
  'progress_claims',
  'subcontractor_contracts',
  'subcontractor_bills',
  'purchase_requests',
'sales_quotations',
]);

const TABLES_WITH_STATUS_SYNC = new Set([
  'purchase_orders',
  'sales_orders',
  'expenses',
  'payments',
  'cash_transfers',
  'stock_adjustments',
  'notes',
  'returns',
  'payroll_runs',
  'leave_requests',
  'employee_advances',
  'custom_approval_requests',
  'boms',
  'production_orders',
  'service_contracts',
  'work_orders',
  'projects',
  'project_budgets',
  'project_variation_orders',
  'progress_claims',
  'subcontractor_contracts',
  'subcontractor_bills',
  'purchase_requests',
'sales_quotations',
]);

const TABLES_WITH_APPROVAL_COLUMNS = new Set([
  'purchase_orders',
  'cash_transfers',
  'payments',
  'payroll_runs',
  'leave_requests',
  'boms',
  'production_orders',
  'service_contracts',
  'projects',
  'project_variation_orders',
  'purchase_requests',
]);

async function syncEntityDocument(client, companyId, entityTable, entityId, {
  approvalRequestId,
  targetStatus, // 'pending_approval' | 'approved' | 'rejected' | 'returned_for_edit' | 'draft'
  actorUserId = null,
  comment = null,
}) {
  if (!ENTITY_SYNC_TABLES.has(entityTable)) return;

  await client.query(
    `UPDATE ${entityTable} SET approval_request_id = $1 WHERE id = $2 AND company_id = $3`,
    [approvalRequestId, entityId, companyId]
  );

  if (!TABLES_WITH_STATUS_SYNC.has(entityTable)) return;

  if (targetStatus === 'approved' && TABLES_WITH_APPROVAL_COLUMNS.has(entityTable)) {
    const finalStatus = ['boms', 'service_contracts'].includes(entityTable) ? 'active' : 'approved';
    await client.query(
      `UPDATE ${entityTable}
       SET status = $1, approved_by = $2, approved_at = NOW()
       WHERE id = $3 AND company_id = $4`,
      [finalStatus, actorUserId, entityId, companyId]
    );
    return;
  }

  if (targetStatus === 'rejected' && ['purchase_orders', 'cash_transfers'].includes(entityTable)) {
    await client.query(
      `UPDATE ${entityTable}
       SET status = 'rejected', rejected_by = $1, rejected_at = NOW(), rejection_reason = $2
       WHERE id = $3 AND company_id = $4`,
      [actorUserId, comment, entityId, companyId]
    );
    return;
  }

  if (targetStatus === 'rejected' && entityTable === 'leave_requests') {
    await client.query(
      `UPDATE leave_requests SET status = 'rejected', rejection_reason = $1
       WHERE id = $2 AND company_id = $3`,
      [comment, entityId, companyId]
    );
    return;
  }

  // ── دورة مستندات المبيعات والمشتريات (2026-12-02) ──
  // عند الرفض: احفظ السبب
  if (targetStatus === 'rejected' && ['purchase_requests', 'sales_quotations'].includes(entityTable)) {
    await client.query(
      `UPDATE ${entityTable}
          SET status = 'rejected',
              rejected_reason = $1
        WHERE id = $2 AND company_id = $3`,
      [comment, entityId, companyId]
    );
    return;
  }

  // عند الإعادة للتعديل: امسح سبب الرفض القديم
  if (targetStatus === 'returned_for_edit' && ['purchase_requests', 'sales_quotations'].includes(entityTable)) {
    await client.query(
      `UPDATE ${entityTable}
          SET status = 'returned_for_edit',
              rejected_reason = NULL
        WHERE id = $1 AND company_id = $2`,
      [entityId, companyId]
    );
    return;
  }

  let resolvedStatus = targetStatus;
  if (targetStatus === 'approved') {
    if (['projects', 'subcontractor_contracts'].includes(entityTable)) resolvedStatus = 'active';
    else if (entityTable === 'work_orders') resolvedStatus = 'scheduled';
  }

  await client.query(
    `UPDATE ${entityTable} SET status = $1 WHERE id = $2 AND company_id = $3`,
    [resolvedStatus, entityId, companyId]
  );
}

async function notifyStepApprovers(companyId, request, activeSteps) {
  if (!activeSteps || activeSteps.length === 0) return;
  const notifyClient = await pool.connect();
  try {
    const userIds = new Set();
    for (const st of activeSteps) {
      if (st.assigned_user_id) {
        userIds.add(st.assigned_user_id);
      } else if (st.assigned_role_id) {
        const r = await notifyClient.query(
          `SELECT ur.user_id
           FROM user_roles ur
           JOIN users u ON u.id = ur.user_id
           WHERE ur.role_id = $1 AND u.company_id = $2 AND u.is_active = TRUE`,
          [st.assigned_role_id, companyId]
        );
        for (const row of r.rows) userIds.add(row.user_id);
      }
    }

    for (const uid of userIds) {
      await Notification.create(notifyClient, {
        companyId,
        userId: uid,
        type: 'approval_pending',
        title: `طلب موافقة جديد: ${request.request_number}`,
        message: `${request.title} (${request.document_number || ''}) بانتظار قرارك.`,
        metadata: {
          approval_request_id: request.id,
          document_type: request.document_type,
          entity_table: request.entity_table,
          entity_id: request.entity_id,
          amount: request.amount,
        },
        referenceType: 'approval_request',
        referenceId: request.id,
        uniqueKey: `approval_pending:${request.id}:rev${request.revision_count}:step${request.current_step_order}:u${uid}`,
      });
    }
  } catch (e) {
    console.error('[approvalEngine] notifyStepApprovers failed:', e.message);
  } finally {
    notifyClient.release();
  }
}

async function notifyRequester(companyId, request, outcome, comment = null) {
  const notifyClient = await pool.connect();
  try {
    const labels = {
      approved: 'تم اعتماد طلبك',
      rejected: 'تم رفض طلبك',
      returned_for_edit: 'تمت إعادة طلبك للتعديل',
    };
    await Notification.create(notifyClient, {
      companyId,
      userId: request.requested_by,
      type: `approval_${outcome}`,
      title: `${labels[outcome] || 'تحديث طلب الموافقة'}: ${request.request_number}`,
      message: `${request.title}${comment ? ` — ${comment}` : ''}`,
      metadata: {
        approval_request_id: request.id,
        document_type: request.document_type,
        entity_table: request.entity_table,
        entity_id: request.entity_id,
        status: outcome,
      },
      referenceType: 'approval_request',
      referenceId: request.id,
      uniqueKey: `approval_outcome:${request.id}:rev${request.revision_count}:${outcome}`,
    });
  } catch (e) {
    console.error('[approvalEngine] notifyRequester failed:', e.message);
  } finally {
    notifyClient.release();
  }
}

/**
 * تفعيل أول مجموعة خطوات صالحة مع تخطي الخطوات المسموح بتخطيها إذا كان المعتمد هو مقدم الطلب
 */
async function activateNextStepGroup(client, companyId, request, revisionNo, startOrder) {
  const stepsRes = await client.query(
    `SELECT * FROM approval_request_steps
     WHERE request_id = $1 AND company_id = $2 AND revision_no = $3
       AND status = 'waiting' AND step_order >= $4
     ORDER BY step_order ASC, created_at ASC`,
    [request.id, companyId, revisionNo, startOrder]
  );

  if (!stepsRes.rowCount) {
    return { completedAll: true, activatedSteps: [] };
  }

  const orders = [...new Set(stepsRes.rows.map((s) => s.step_order))];
  for (const order of orders) {
    const group = stepsRes.rows.filter((s) => s.step_order === order);
    const activated = [];

    for (const st of group) {
      // تخطي اختياري إذا كان القالب يسمح وكانت الخطوة لمقدم الطلب نفسه
      const wfStepRes = st.workflow_step_id
        ? await client.query(
            `SELECT can_skip_if_requester_is_approver, sla_hours
             FROM approval_workflow_steps
             WHERE id = $1 AND company_id = $2`,
            [st.workflow_step_id, companyId]
          )
        : { rows: [] };
      const wfStep = wfStepRes.rows[0];

      if (wfStep?.can_skip_if_requester_is_approver && st.assigned_user_id === request.requested_by) {
        await client.query(
          `UPDATE approval_request_steps
           SET status = 'skipped', is_active_step = FALSE, acted_at = NOW(), comment = 'تخطي تلقائي (نفس مقدم الطلب)'
           WHERE id = $1 AND company_id = $2`,
          [st.id, companyId]
        );
        await client.query(
          `INSERT INTO approval_decisions (company_id, request_id, request_step_id, revision_no, step_order, action, actor_user_id, comment)
           VALUES ($1,$2,$3,$4,$5,'skipped',$6,'تخطي تلقائي')`,
          [companyId, request.id, st.id, revisionNo, order, request.requested_by]
        );
        continue;
      }

      const dueAt = wfStep?.sla_hours
        ? new Date(Date.now() + Number(wfStep.sla_hours) * 3600000)
        : null;

      const upd = await client.query(
        `UPDATE approval_request_steps
         SET status = 'pending', is_active_step = TRUE, due_at = $1
         WHERE id = $2 AND company_id = $3
         RETURNING *`,
        [dueAt, st.id, companyId]
      );
      activated.push(upd.rows[0]);
    }

    if (activated.length > 0) {
      const minDue = activated
        .map((a) => (a.due_at ? new Date(a.due_at).getTime() : null))
        .filter((v) => v !== null)
        .sort((a, b) => a - b)[0];

      await client.query(
        `UPDATE approval_requests
         SET current_step_order = $1,
             due_at = $2
         WHERE id = $3 AND company_id = $4`,
        [order, minDue ? new Date(minDue) : null, request.id, companyId]
      );
      return { completedAll: false, activatedSteps: activated, currentOrder: order };
    }
  }

  return { completedAll: true, activatedSteps: [] };
}

/**
 * إرسال مستند لمحرك الموافقات المركزي
 */
const submitDocument = async (companyId, userId, payload, externalClient = null) => {
  const run = async (client) => {
    await setTenantContext(client, companyId, userId);

    const enabled = await settingsService.getOne(companyId, 'approvals_enabled', true, client);
    if (enabled === false) {
      return { required: false, auto_approved: true, request: null };
    }

    const {
      document_type,
      entity_table,
      entity_id,
      document_number = null,
      title,
      amount = 0,
      currency_id = null,
      branch_id = null,
      department_id = null,
      payment_type = null,
      discount_rate = null,
      difference_amount = null,
      category = null,
      metadata = {},
    } = payload;

    if (!document_type || !entity_table || !entity_id || !title) {
      throw new ApiError(400, 'document_type و entity_table و entity_id و title مطلوبة');
    }

    // البحث عن طلب قائم على نفس المستند
    const existingRes = await client.query(
      `SELECT * FROM approval_requests
       WHERE company_id = $1 AND entity_table = $2 AND entity_id = $3
         AND status IN ('pending', 'returned_for_edit')
       FOR UPDATE`,
      [companyId, entity_table, entity_id]
    );
    const existingReq = existingRes.rows[0] || null;
    if (existingReq && existingReq.status === 'pending') {
      throw new ApiError(409, `يوجد طلب موافقة قيد الانتظار بالفعل (${existingReq.request_number})`);
    }

    const workflows = await ApprovalWorkflow.findActiveByDocumentType(client, companyId, document_type);
    const evalContext = {
      amount: Number(amount || 0),
      branch_id,
      department_id,
      currency_id,
      payment_type,
      discount_rate,
      difference_amount,
      category,
      metadata,
    };

    const matched = pickMatchingWorkflow(workflows, evalContext);
    if (!matched) {
      // لا يوجد قالب موافقة منطبق → اعتماد مباشر تلقائي
      return { required: false, auto_approved: true, request: null };
    }

    const { workflow, steps } = matched;

    if (steps.length === 0 && workflow.auto_approve_if_no_steps) {
      return { required: false, auto_approved: true, request: null };
    }

    let request;
    let revisionNo = 1;
    let startOrder = 1;

    if (existingReq) {
      revisionNo = existingReq.revision_count + 1;
      startOrder =
        workflow.on_resubmit_mode === 'resume_from_returned_step' && existingReq.returned_from_step_order
          ? existingReq.returned_from_step_order
          : 1;

      const upd = await client.query(
        `UPDATE approval_requests
         SET workflow_id = $1,
             document_number = COALESCE($2, document_number),
             title = $3,
             amount = $4,
             currency_id = COALESCE($5, currency_id),
             branch_id = COALESCE($6, branch_id),
             department_id = COALESCE($7, department_id),
             metadata = $8::jsonb,
             status = 'pending',
             revision_count = $9,
             submitted_at = NOW(),
             final_decision_by = NULL,
             final_decision_at = NULL,
             final_comment = NULL
         WHERE id = $10 AND company_id = $11
         RETURNING *`,
        [
          workflow.id,
          document_number,
          title,
          Number(amount || 0),
          currency_id,
          branch_id,
          department_id,
          JSON.stringify(metadata || {}),
          revisionNo,
          existingReq.id,
          companyId,
        ]
      );
      request = upd.rows[0];
    } else {
      const reqNum = await NumberingService.next(client, companyId, 'approval_request', {
        prefix: 'APR-',
        pad: 5,
      });

      const ins = await client.query(
        `INSERT INTO approval_requests (
           company_id, request_number, workflow_id, document_type,
           entity_table, entity_id, document_number, title,
           amount, currency_id, branch_id, department_id, metadata,
           requested_by, status, revision_count
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,'pending',1)
         RETURNING *`,
        [
          companyId,
          reqNum,
          workflow.id,
          document_type,
          entity_table,
          entity_id,
          document_number,
          title,
          Number(amount || 0),
          currency_id,
          branch_id,
          department_id,
          JSON.stringify(metadata || {}),
          userId,
        ]
      );
      request = ins.rows[0];
    }

    // إنشاء لقطة الخطوات (Snapshot)
    for (const s of steps) {
      const isBeforeResume = existingReq && s.step_order < startOrder;
      const resolved = await resolveStepApprover(client, companyId, s, {
        requested_by: request.requested_by,
        document_type,
        department_id,
        branch_id,
      });

      await client.query(
        `INSERT INTO approval_request_steps (
           company_id, request_id, workflow_step_id, revision_no,
           step_order, step_name, execution_mode, parallel_completion_rule,
           approver_type, assigned_user_id, assigned_role_id,
           delegated_from_user_id, delegation_id, status, is_active_step, comment
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,FALSE,$15)`,
        [
          companyId,
          request.id,
          s.id,
          revisionNo,
          s.step_order,
          s.step_name,
          s.execution_mode,
          s.parallel_completion_rule,
          s.approver_type,
          resolved.assigned_user_id,
          resolved.assigned_role_id,
          resolved.delegated_from_user_id,
          resolved.delegation_id,
          isBeforeResume ? 'skipped' : 'waiting',
          isBeforeResume ? 'معتمد قبل إعادة التعديل' : null,
        ]
      );
    }

    await client.query(
      `INSERT INTO approval_decisions (company_id, request_id, revision_no, action, actor_user_id, comment)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [
        companyId,
        request.id,
        revisionNo,
        existingReq ? 'resubmitted' : 'submitted',
        userId,
        payload.comment || null,
      ]
    );

    const activation = await activateNextStepGroup(client, companyId, request, revisionNo, startOrder);

    if (activation.completedAll) {
      await client.query(
        `UPDATE approval_requests
         SET status = 'approved', final_decision_by = $1, final_decision_at = NOW(), final_comment = 'اعتماد تلقائي'
         WHERE id = $2 AND company_id = $3`,
        [userId, request.id, companyId]
      );
      await syncEntityDocument(client, companyId, entity_table, entity_id, {
        approvalRequestId: request.id,
        targetStatus: 'approved',
        actorUserId: userId,
      });
      const full = await ApprovalRequest.findById(client, companyId, request.id);
      return { required: true, auto_approved: true, request: full, pendingNotifications: [] };
    }

    await syncEntityDocument(client, companyId, entity_table, entity_id, {
      approvalRequestId: request.id,
      targetStatus: 'pending_approval',
    });

    const full = await ApprovalRequest.findById(client, companyId, request.id);
    return {
      required: true,
      auto_approved: false,
      request: full,
      pendingNotifications: [{ request: full, activeSteps: activation.activatedSteps }],
    };
  };

  if (externalClient) {
    return run(externalClient);
  }

  const outcome = await withTenantTx(companyId, userId, run);
  for (const n of outcome.pendingNotifications || []) {
    await notifyStepApprovers(companyId, n.request, n.activeSteps);
  }
  return outcome;
};

/**
 * اتخاذ قرار في طلب موافقة: approve | reject | return_for_edit
 */
const decide = async (companyId, userId, requestId, { decision, comment = null, step_id = null }, isOwner = false) => {
  if (!['approve', 'reject', 'return_for_edit'].includes(decision)) {
    throw new ApiError(400, 'القرار يجب أن يكون approve أو reject أو return_for_edit');
  }

  const result = await withTenantTx(companyId, userId, async (client) => {
    const reqRes = await client.query(
      `SELECT ar.*, aw.allow_self_approval
       FROM approval_requests ar
       LEFT JOIN approval_workflows aw ON aw.id = ar.workflow_id AND aw.company_id = ar.company_id
       WHERE ar.id = $1 AND ar.company_id = $2
       FOR UPDATE OF ar`,
      [requestId, companyId]
    );
    if (!reqRes.rowCount) throw new ApiError(404, 'طلب الموافقة غير موجود');
    const request = reqRes.rows[0];

    if (request.status !== 'pending') {
      throw new ApiError(400, `لا يمكن اتخاذ قرار على طلب في حالة "${request.status}"`);
    }

    // قاعدة منع اعتماد الشخص لطلبه بنفسه
    if (request.requested_by === userId && !request.allow_self_approval && !isOwner) {
      throw new ApiError(403, 'لا يُسمح لمقدم الطلب باعتماد أو مراجعة طلبه بنفسه');
    }

    // جلب الخطوة النشطة التي يملك المستخدم صلاحية البت فيها
    const stepParams = [request.id, request.revision_count, companyId, userId];
    let stepFilter = '';
    if (step_id) {
      stepParams.push(step_id);
      stepFilter = `AND ars.id = $${stepParams.length}`;
    }

    const stepRes = await client.query(
      `SELECT ars.*
       FROM approval_request_steps ars
       WHERE ars.request_id = $1
         AND ars.revision_no = $2
         AND ars.company_id = $3
         AND ars.is_active_step = TRUE
         AND ars.status = 'pending'
         ${stepFilter}
         AND (
           ars.assigned_user_id = $4
           OR EXISTS (
             SELECT 1 FROM user_roles ur WHERE ur.user_id = $4 AND ur.role_id = ars.assigned_role_id
           )
           OR EXISTS (
             SELECT 1 FROM approval_delegations ad
             WHERE ad.company_id = $3
               AND ad.delegator_user_id = ars.assigned_user_id
               AND ad.delegate_user_id = $4
               AND ad.is_active = TRUE
               AND ad.valid_from <= NOW()
               AND ad.valid_to >= NOW()
               AND (ad.document_type IS NULL OR ad.document_type = $5)
           )
         )
       ORDER BY ars.step_order ASC
       LIMIT 1
       FOR UPDATE OF ars`,
      [...stepParams, request.document_type]
    );

    // إذا كان Owner يمكنه الاعتماد/الرفض إدارياً على أول خطوة نشطة إن لم يكن معيناً مباشرة
    let step = stepRes.rows[0] || null;
    if (!step && isOwner) {
      const ownerStepRes = await client.query(
        `SELECT * FROM approval_request_steps
         WHERE request_id = $1 AND revision_no = $2 AND company_id = $3
           AND is_active_step = TRUE AND status = 'pending'
         ORDER BY step_order ASC LIMIT 1 FOR UPDATE`,
        [request.id, request.revision_count, companyId]
      );
      step = ownerStepRes.rows[0] || null;
    }

    if (!step) {
      throw new ApiError(403, 'لا توجد خطوة موافقة نشطة مخصصة لك في هذا الطلب');
    }

    const onBehalfOf =
      step.assigned_user_id && step.assigned_user_id !== userId
        ? step.assigned_user_id
        : step.delegated_from_user_id || null;

    const stepStatus =
      decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'returned';
    const actionLabel =
      decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'returned_for_edit';

    await client.query(
      `UPDATE approval_request_steps
       SET status = $1, is_active_step = FALSE, acted_by = $2, acted_at = NOW(), comment = $3
       WHERE id = $4 AND company_id = $5`,
      [stepStatus, userId, comment, step.id, companyId]
    );

    await client.query(
      `INSERT INTO approval_decisions (
         company_id, request_id, request_step_id, revision_no, step_order,
         action, actor_user_id, on_behalf_of_user_id, comment
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        companyId,
        request.id,
        step.id,
        request.revision_count,
        step.step_order,
        actionLabel,
        userId,
        onBehalfOf,
        comment,
      ]
    );

    // ─── حالة الرفض أو الإعادة للتعديل ───
    if (decision === 'reject' || decision === 'return_for_edit') {
      await client.query(
        `UPDATE approval_request_steps
         SET status = 'cancelled', is_active_step = FALSE
         WHERE request_id = $1 AND company_id = $2 AND revision_no = $3 AND status IN ('pending', 'waiting')`,
        [request.id, companyId, request.revision_count]
      );

      const finalReqStatus = decision === 'reject' ? 'rejected' : 'returned_for_edit';
      await client.query(
        `UPDATE approval_requests
         SET status = $1,
             returned_from_step_order = CASE WHEN $1 = 'returned_for_edit' THEN $2 ELSE returned_from_step_order END,
             final_decision_by = $3,
             final_decision_at = NOW(),
             final_comment = $4,
             due_at = NULL
         WHERE id = $5 AND company_id = $6`,
        [finalReqStatus, step.step_order, userId, comment, request.id, companyId]
      );

      await syncEntityDocument(client, companyId, request.entity_table, request.entity_id, {
        approvalRequestId: request.id,
        targetStatus: finalReqStatus,
        actorUserId: userId,
        comment,
      });

      const full = await ApprovalRequest.findById(client, companyId, request.id);
      return { request: full, outcome: finalReqStatus, nextSteps: [] };
    }

    // ─── حالة الموافقة ───
    if (step.execution_mode === 'parallel' && step.parallel_completion_rule === 'any_one') {
      await client.query(
        `UPDATE approval_request_steps
         SET status = 'skipped', is_active_step = FALSE, comment = 'تم الاكتفاء بموافقة أحد المعتمدين المتوازيين'
         WHERE request_id = $1 AND company_id = $2 AND revision_no = $3 AND step_order = $4 AND status = 'pending'`,
        [request.id, companyId, request.revision_count, step.step_order]
      );
    } else {
      const remSameOrder = await client.query(
        `SELECT 1 FROM approval_request_steps
         WHERE request_id = $1 AND company_id = $2 AND revision_no = $3 AND step_order = $4 AND status = 'pending'
         LIMIT 1`,
        [request.id, companyId, request.revision_count, step.step_order]
      );
      if (remSameOrder.rowCount) {
        const full = await ApprovalRequest.findById(client, companyId, request.id);
        return { request: full, outcome: 'pending_parallel', nextSteps: [] };
      }
    }

    // الانتقال إلى مجموعة الخطوة التالية
    const nextActivation = await activateNextStepGroup(
      client,
      companyId,
      request,
      request.revision_count,
      step.step_order + 1
    );

    if (nextActivation.completedAll) {
      await client.query(
        `UPDATE approval_requests
         SET status = 'approved', final_decision_by = $1, final_decision_at = NOW(),
             final_comment = $2, due_at = NULL
         WHERE id = $3 AND company_id = $4`,
        [userId, comment, request.id, companyId]
      );

      await syncEntityDocument(client, companyId, request.entity_table, request.entity_id, {
        approvalRequestId: request.id,
        targetStatus: 'approved',
        actorUserId: userId,
        comment,
      });

      const full = await ApprovalRequest.findById(client, companyId, request.id);
      return { request: full, outcome: 'approved', nextSteps: [] };
    }

    const full = await ApprovalRequest.findById(client, companyId, request.id);
    return { request: full, outcome: 'advanced', nextSteps: nextActivation.activatedSteps };
  });

  if (['approved', 'rejected', 'returned_for_edit'].includes(result.outcome)) {
    await notifyRequester(companyId, result.request, result.outcome, comment);
  } else if (result.nextSteps.length > 0) {
    await notifyStepApprovers(companyId, result.request, result.nextSteps);
  }

  return result.request;
};

/**
 * إلغاء طلب موافقة من مقدم الطلب وإعادة المستند لمسودة
 */
const cancel = async (companyId, userId, requestId, comment = null, isOwner = false) => {
  return withTenantTx(companyId, userId, async (client) => {
    const reqRes = await client.query(
      `SELECT * FROM approval_requests WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [requestId, companyId]
    );
    if (!reqRes.rowCount) throw new ApiError(404, 'طلب الموافقة غير موجود');
    const request = reqRes.rows[0];

    if (!['pending', 'returned_for_edit'].includes(request.status)) {
      throw new ApiError(400, `لا يمكن إلغاء طلب في حالة "${request.status}"`);
    }
    if (request.requested_by !== userId && !isOwner) {
      throw new ApiError(403, 'فقط مقدم الطلب أو مالك الشركة يمكنه سحب الطلب');
    }

    await client.query(
      `UPDATE approval_request_steps
       SET status = 'cancelled', is_active_step = FALSE
       WHERE request_id = $1 AND company_id = $2 AND status IN ('pending', 'waiting')`,
      [request.id, companyId]
    );

    await client.query(
      `UPDATE approval_requests
       SET status = 'cancelled', final_decision_by = $1, final_decision_at = NOW(), final_comment = $2, due_at = NULL
       WHERE id = $3 AND company_id = $4`,
      [userId, comment, request.id, companyId]
    );

    await client.query(
      `INSERT INTO approval_decisions (company_id, request_id, revision_no, action, actor_user_id, comment)
       VALUES ($1,$2,$3,'cancelled',$4,$5)`,
      [companyId, request.id, request.revision_count, userId, comment]
    );

    await syncEntityDocument(client, companyId, request.entity_table, request.entity_id, {
      approvalRequestId: null,
      targetStatus: 'draft',
    });

    return ApprovalRequest.findById(client, companyId, request.id);
  });
};

async function dispatchPendingNotifications(companyId, outcome) {
  if (!outcome?.pendingNotifications?.length) return;
  for (const n of outcome.pendingNotifications) {
    await notifyStepApprovers(companyId, n.request, n.activeSteps);
  }
}

module.exports = {
  submitDocument,
  decide,
  cancel,
  dispatchPendingNotifications,
};