// services/approvals/approvalWorkflowService.js
const ApiError = require('../../errors/ApiError');
const ApprovalWorkflow = require('../../models/ApprovalWorkflow');
const { VALID_DOCUMENT_TYPES } = ApprovalWorkflow;
const { withTenantTx } = require('../treasury/treasuryHelper');

async function validateStepsAndConditions(client, companyId, conditions = [], steps = []) {
  for (const s of steps) {
    if (s.approver_type === 'user') {
      const u = await client.query(
        `SELECT id FROM users WHERE id = $1 AND company_id = $2`,
        [s.approver_user_id, companyId]
      );
      if (!u.rowCount) throw new ApiError(400, 'المستخدم المعتمد المحدد غير موجود في هذه الشركة');
    }
    if (s.approver_type === 'role') {
      const r = await client.query(
        `SELECT id FROM roles WHERE id = $1 AND company_id = $2`,
        [s.approver_role_id, companyId]
      );
      if (!r.rowCount) throw new ApiError(400, 'الدور الوظيفي المعتمد غير موجود في هذه الشركة');
    }
  }
}

const list = async (companyId, filters) => ApprovalWorkflow.list(companyId, filters);

const getById = async (companyId, id) => {
  const wf = await ApprovalWorkflow.findById(null, companyId, id);
  if (!wf) throw new ApiError(404, 'قالب الموافقة غير موجود');
  return wf;
};

const create = async (companyId, userId, payload) => {
  return withTenantTx(companyId, userId, async (client) => {
    if (!payload.document_type || !VALID_DOCUMENT_TYPES.includes(payload.document_type)) {
      throw new ApiError(400, `نوع مستند غير صالح: ${payload.document_type}`);
    }

    const conditions = Array.isArray(payload.conditions) ? payload.conditions : [];
    const steps = Array.isArray(payload.steps) ? payload.steps : [];
    await validateStepsAndConditions(client, companyId, conditions, steps);

    const wfRes = await client.query(
      `INSERT INTO approval_workflows (
         company_id, code, name, description, document_type, priority,
         allow_self_approval, on_resubmit_mode, auto_approve_if_no_steps,
         is_active, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id`,
      [
        companyId,
        payload.code || null,
        String(payload.name).trim(),
        payload.description || null,
        payload.document_type,
        Number(payload.priority ?? 100),
        Boolean(payload.allow_self_approval ?? false),
        payload.on_resubmit_mode || 'restart',
        Boolean(payload.auto_approve_if_no_steps ?? false),
        payload.is_active ?? true,
        userId,
      ]
    );
    const workflowId = wfRes.rows[0].id;

    for (const c of conditions) {
      await client.query(
        `INSERT INTO approval_workflow_conditions (company_id, workflow_id, field_name, operator, value_json)
         VALUES ($1,$2,$3,$4,$5::jsonb)`,
        [companyId, workflowId, c.field_name, c.operator, JSON.stringify(c.value_json)]
      );
    }

    for (const s of steps) {
      await client.query(
        `INSERT INTO approval_workflow_steps (
           company_id, workflow_id, step_order, step_name,
           execution_mode, parallel_completion_rule,
           approver_type, approver_user_id, approver_role_id,
           min_amount, max_amount, sla_hours,
           can_skip_if_requester_is_approver, is_active
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          companyId,
          workflowId,
          Number(s.step_order),
          String(s.step_name).trim(),
          s.execution_mode || 'sequential',
          s.parallel_completion_rule || 'all',
          s.approver_type,
          s.approver_user_id || null,
          s.approver_role_id || null,
          s.min_amount !== undefined && s.min_amount !== null ? Number(s.min_amount) : null,
          s.max_amount !== undefined && s.max_amount !== null ? Number(s.max_amount) : null,
          s.sla_hours !== undefined && s.sla_hours !== null ? Number(s.sla_hours) : null,
          Boolean(s.can_skip_if_requester_is_approver ?? false),
          s.is_active ?? true,
        ]
      );
    }

    return ApprovalWorkflow.findById(client, companyId, workflowId);
  });
};

const update = async (companyId, userId, id, payload) => {
  return withTenantTx(companyId, userId, async (client) => {
    const lock = await client.query(
      `SELECT * FROM approval_workflows WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!lock.rowCount) throw new ApiError(404, 'قالب الموافقة غير موجود');

    if (payload.document_type !== undefined && !VALID_DOCUMENT_TYPES.includes(payload.document_type)) {
      throw new ApiError(400, `نوع مستند غير صالح: ${payload.document_type}`);
    }

    await client.query(
      `UPDATE approval_workflows
       SET code = COALESCE($1, code),
           name = COALESCE($2, name),
           description = COALESCE($3, description),
           document_type = COALESCE($4, document_type),
           priority = COALESCE($5, priority),
           allow_self_approval = COALESCE($6, allow_self_approval),
           on_resubmit_mode = COALESCE($7, on_resubmit_mode),
           auto_approve_if_no_steps = COALESCE($8, auto_approve_if_no_steps),
           is_active = COALESCE($9, is_active)
       WHERE id = $10 AND company_id = $11`,
      [
        payload.code ?? null,
        payload.name ? String(payload.name).trim() : null,
        payload.description ?? null,
        payload.document_type ?? null,
        payload.priority !== undefined ? Number(payload.priority) : null,
        payload.allow_self_approval !== undefined ? Boolean(payload.allow_self_approval) : null,
        payload.on_resubmit_mode ?? null,
        payload.auto_approve_if_no_steps !== undefined ? Boolean(payload.auto_approve_if_no_steps) : null,
        payload.is_active !== undefined ? Boolean(payload.is_active) : null,
        id,
        companyId,
      ]
    );

    if (Array.isArray(payload.conditions)) {
      await client.query(
        `DELETE FROM approval_workflow_conditions WHERE workflow_id = $1 AND company_id = $2`,
        [id, companyId]
      );
      for (const c of payload.conditions) {
        await client.query(
          `INSERT INTO approval_workflow_conditions (company_id, workflow_id, field_name, operator, value_json)
           VALUES ($1,$2,$3,$4,$5::jsonb)`,
          [companyId, id, c.field_name, c.operator, JSON.stringify(c.value_json)]
        );
      }
    }

    if (Array.isArray(payload.steps)) {
      await validateStepsAndConditions(client, companyId, [], payload.steps);
      await client.query(
        `DELETE FROM approval_workflow_steps WHERE workflow_id = $1 AND company_id = $2`,
        [id, companyId]
      );
      for (const s of payload.steps) {
        await client.query(
          `INSERT INTO approval_workflow_steps (
             company_id, workflow_id, step_order, step_name,
             execution_mode, parallel_completion_rule,
             approver_type, approver_user_id, approver_role_id,
             min_amount, max_amount, sla_hours,
             can_skip_if_requester_is_approver, is_active
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            companyId,
            id,
            Number(s.step_order),
            String(s.step_name).trim(),
            s.execution_mode || 'sequential',
            s.parallel_completion_rule || 'all',
            s.approver_type,
            s.approver_user_id || null,
            s.approver_role_id || null,
            s.min_amount !== undefined && s.min_amount !== null ? Number(s.min_amount) : null,
            s.max_amount !== undefined && s.max_amount !== null ? Number(s.max_amount) : null,
            s.sla_hours !== undefined && s.sla_hours !== null ? Number(s.sla_hours) : null,
            Boolean(s.can_skip_if_requester_is_approver ?? false),
            s.is_active ?? true,
          ]
        );
      }
    }

    return ApprovalWorkflow.findById(client, companyId, id);
  });
};

const remove = async (companyId, userId, id) => {
  return withTenantTx(companyId, userId, async (client) => {
    const used = await client.query(
      `SELECT 1 FROM approval_requests WHERE workflow_id = $1 AND company_id = $2 AND status = 'pending' LIMIT 1`,
      [id, companyId]
    );
    if (used.rowCount) {
      throw new ApiError(400, 'لا يمكن حذف قالب مرتبط بطلبات موافقة نشطة — قم بتعطيله بدلاً من حذفه');
    }
    const del = await client.query(
      `DELETE FROM approval_workflows WHERE id = $1 AND company_id = $2 RETURNING id`,
      [id, companyId]
    );
    if (!del.rowCount) throw new ApiError(404, 'قالب الموافقة غير موجود');
    return { id, deleted: true };
  });
};

module.exports = { list, getById, create, update, remove };