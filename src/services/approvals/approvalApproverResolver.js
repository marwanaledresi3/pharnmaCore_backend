// services/approvals/approvalApproverResolver.js
const ApprovalDelegation = require('../../models/ApprovalDelegation');

/**
 * يحل المعتمد الفعلي لخطوة الموافقة مع تطبيق التفويض النشط إن وُجد
 */
async function resolveStepApprover(client, companyId, step, context) {
  const { requested_by, document_type, department_id, branch_id } = context;

  let baseUserId = null;
  let assignedRoleId = null;

  if (step.approver_type === 'user') {
    baseUserId = step.approver_user_id || null;
  } else if (step.approver_type === 'role') {
    assignedRoleId = step.approver_role_id || null;
  } else if (step.approver_type === 'direct_manager') {
    const r = await client.query(
      `SELECT mgr.user_id AS manager_user_id
       FROM employees emp
       JOIN employees mgr ON mgr.id = emp.manager_id AND mgr.company_id = emp.company_id
       JOIN users u ON u.id = mgr.user_id AND u.company_id = emp.company_id AND u.is_active = TRUE
       WHERE emp.company_id = $1 AND emp.user_id = $2 AND mgr.user_id IS NOT NULL
       LIMIT 1`,
      [companyId, requested_by]
    );
    baseUserId = r.rows[0]?.manager_user_id || null;
  } else if (step.approver_type === 'department_manager') {
    let deptId = department_id || null;
    if (!deptId) {
      const empRes = await client.query(
        `SELECT department_id FROM employees WHERE company_id = $1 AND user_id = $2 LIMIT 1`,
        [companyId, requested_by]
      );
      deptId = empRes.rows[0]?.department_id || null;
    }
    if (deptId) {
      const dRes = await client.query(
        `SELECT mgr.user_id AS dept_mgr_user_id
         FROM departments d
         JOIN employees mgr ON mgr.id = d.manager_id AND mgr.company_id = d.company_id
         JOIN users u ON u.id = mgr.user_id AND u.company_id = d.company_id AND u.is_active = TRUE
         WHERE d.company_id = $1 AND d.id = $2 AND mgr.user_id IS NOT NULL
         LIMIT 1`,
        [companyId, deptId]
      );
      baseUserId = dRes.rows[0]?.dept_mgr_user_id || null;
    }
  } else if (step.approver_type === 'branch_manager') {
    let brId = branch_id || null;
    if (!brId) {
      const uRes = await client.query(
        `SELECT branch_id FROM users WHERE id = $1 AND company_id = $2`,
        [requested_by, companyId]
      );
      brId = uRes.rows[0]?.branch_id || null;
    }
    if (brId) {
      const bMgrRes = await client.query(
        `SELECT u.id
         FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id AND r.company_id = u.company_id
         WHERE u.company_id = $1 AND u.branch_id = $2 AND u.is_active = TRUE
           AND r.name IN ('Manager', 'Branch Manager', 'Owner')
         ORDER BY (r.name = 'Branch Manager') DESC, u.created_at ASC
         LIMIT 1`,
        [companyId, brId]
      );
      baseUserId = bMgrRes.rows[0]?.id || null;
    }
  }

  // Fallback إلى دور مدير أو مالك إذا تعذر حل المدير المباشر/القسم
  if (!baseUserId && !assignedRoleId) {
    const ownerRes = await client.query(
      `SELECT u.id
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id AND r.company_id = u.company_id
       WHERE u.company_id = $1 AND u.is_active = TRUE AND r.name IN ('Manager', 'Owner')
       ORDER BY (r.name = 'Manager') DESC, u.created_at ASC
       LIMIT 1`,
      [companyId]
    );
    baseUserId = ownerRes.rows[0]?.id || null;
  }

  // التحقق من أن المستخدم الأساسي نشط إن وُجد
  if (baseUserId) {
    const activeUser = await client.query(
      `SELECT id FROM users WHERE id = $1 AND company_id = $2 AND is_active = TRUE LIMIT 1`,
      [baseUserId, companyId]
    );
    if (!activeUser.rowCount) {
      baseUserId = null;
    }
  }

  // تطبيق التفويض النشط إذا كان المعتمد مستخدماً محدداً
  let assignedUserId = baseUserId;
  let delegatedFromUserId = null;
  let delegationId = null;

  if (baseUserId) {
    const delegation = await ApprovalDelegation.findActiveDelegate(
      client,
      companyId,
      baseUserId,
      document_type
    );
    if (delegation && delegation.delegate_user_id && delegation.delegate_user_id !== baseUserId) {
      const delegateChk = await client.query(
        `SELECT id FROM users WHERE id = $1 AND company_id = $2 AND is_active = TRUE LIMIT 1`,
        [delegation.delegate_user_id, companyId]
      );
      if (delegateChk.rowCount) {
        assignedUserId = delegation.delegate_user_id;
        delegatedFromUserId = baseUserId;
        delegationId = delegation.id;
      }
    }
  }

  return {
    assigned_user_id: assignedUserId,
    assigned_role_id: assignedRoleId,
    delegated_from_user_id: delegatedFromUserId,
    delegation_id: delegationId,
  };
}

module.exports = { resolveStepApprover };
