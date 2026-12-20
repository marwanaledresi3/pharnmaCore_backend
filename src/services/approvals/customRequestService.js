// services/approvals/customRequestService.js
const ApiError = require('../../errors/ApiError');
const NumberingService = require('../numberingService');
const { withTenantTx, withTenantRead, paginate, round2 } = require('../treasury/treasuryHelper');
const approvalEngine = require('./approvalEngineService');

const list = async (companyId, filters = {}) => {
  return withTenantRead(companyId, async (client) => {
    const { status, category, requested_by, page = 1, limit = 20 } = filters;
    const { page: pg, limit: lm, offset } = paginate(page, limit);

    const params = [companyId];
    const conds = ['cr.company_id = $1'];
    if (status) {
      params.push(status);
      conds.push(`cr.status = $${params.length}`);
    }
    if (category) {
      params.push(category);
      conds.push(`cr.category = $${params.length}`);
    }
    if (requested_by) {
      params.push(requested_by);
      conds.push(`cr.requested_by = $${params.length}`);
    }

    const where = conds.join(' AND ');
    params.push(lm, offset);

    const rows = await client.query(
      `SELECT cr.*, u.name AS requested_by_name, c.code AS currency_code,
              b.name AS branch_name, d.name AS department_name
       FROM custom_approval_requests cr
       JOIN users u ON u.id = cr.requested_by AND u.company_id = cr.company_id
       LEFT JOIN currencies c ON c.id = cr.currency_id
       LEFT JOIN branches b ON b.id = cr.branch_id AND b.company_id = cr.company_id
       LEFT JOIN departments d ON d.id = cr.department_id AND d.company_id = cr.company_id
       WHERE ${where}
       ORDER BY cr.created_at DESC
       LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    const countRes = await client.query(
      `SELECT COUNT(*)::int AS total FROM custom_approval_requests cr WHERE ${where}`,
      params.slice(0, -2)
    );
    const total = countRes.rows[0].total;
    return { items: rows.rows, pagination: { page: pg, limit: lm, total, pages: Math.ceil(total / lm) } };
  });
};

const create = async (companyId, userId, payload = {}) => {
  if (!payload.title || !String(payload.title).trim()) {
    throw new ApiError(400, 'عنوان الطلب الإداري مطلوب');
  }

  const rawAmount = payload.amount ?? 0;
  if (!Number.isFinite(Number(rawAmount)) || Number(rawAmount) < 0) {
    throw new ApiError(400, 'قيمة الطلب الإداري غير صالحة');
  }

  const outcomeRef = { value: null };

  const createdRow = await withTenantTx(companyId, userId, async (client) => {
    if (payload.branch_id) {
      const b = await client.query(
        `SELECT id FROM branches WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [payload.branch_id, companyId]
      );
      if (!b.rowCount) throw new ApiError(400, 'الفرع المحدد غير موجود في هذه الشركة');
    }

    if (payload.department_id) {
      const d = await client.query(
        `SELECT id FROM departments WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [payload.department_id, companyId]
      );
      if (!d.rowCount) throw new ApiError(400, 'القسم المحدد غير موجود في هذه الشركة');
    }

    if (payload.currency_id) {
      const cur = await client.query(
        `SELECT id FROM currencies WHERE id = $1 LIMIT 1`,
        [payload.currency_id]
      );
      if (!cur.rowCount) throw new ApiError(400, 'العملة المحددة غير موجودة');
    }

    const reqNum = await NumberingService.next(client, companyId, 'custom_request', {
      prefix: 'REQ-',
      pad: 5,
    });

    const ins = await client.query(
      `INSERT INTO custom_approval_requests (
         company_id, request_number, category, title, description,
         amount, currency_id, branch_id, department_id, attachment_url,
         status, requested_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'draft',$11)
       RETURNING *`,
      [
        companyId,
        reqNum,
        payload.category || 'general',
        String(payload.title).trim(),
        payload.description || null,
        round2(rawAmount),
        payload.currency_id || null,
        payload.branch_id || null,
        payload.department_id || null,
        payload.attachment_url || null,
        userId,
      ]
    );
    const row = ins.rows[0];

    if (payload.submit_now) {
      const outcome = await approvalEngine.submitDocument(
        companyId,
        userId,
        {
          document_type: 'custom',
          entity_table: 'custom_approval_requests',
          entity_id: row.id,
          document_number: row.request_number,
          title: row.title,
          amount: row.amount,
          currency_id: row.currency_id,
          branch_id: row.branch_id,
          department_id: row.department_id,
          category: row.category,
        },
        client
      );
      outcomeRef.value = outcome;
      if (outcome.auto_approved) {
        await client.query(
          `UPDATE custom_approval_requests SET status = 'approved' WHERE id = $1 AND company_id = $2`,
          [row.id, companyId]
        );
      }
    }

    const finalRes = await client.query(
      `SELECT * FROM custom_approval_requests WHERE id = $1 AND company_id = $2`,
      [row.id, companyId]
    );
    return finalRes.rows[0];
  });

  if (outcomeRef.value) {
    await approvalEngine.dispatchPendingNotifications(companyId, outcomeRef.value);
  }

  return createdRow;
};

const submit = async (companyId, userId, id) => {
  const outcomeRef = { value: null };

  const updatedRow = await withTenantTx(companyId, userId, async (client) => {
    const r = await client.query(
      `SELECT * FROM custom_approval_requests WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [id, companyId]
    );
    if (!r.rowCount) throw new ApiError(404, 'الطلب الإداري غير موجود');
    const row = r.rows[0];
    if (!['draft', 'returned_for_edit'].includes(row.status)) {
      throw new ApiError(400, `لا يمكن إرسال طلب في حالة "${row.status}"`);
    }

    const outcome = await approvalEngine.submitDocument(
      companyId,
      userId,
      {
        document_type: 'custom',
        entity_table: 'custom_approval_requests',
        entity_id: row.id,
        document_number: row.request_number,
        title: row.title,
        amount: row.amount,
        currency_id: row.currency_id,
        branch_id: row.branch_id,
        department_id: row.department_id,
        category: row.category,
      },
      client
    );
    outcomeRef.value = outcome;
    if (outcome.auto_approved) {
      await client.query(
        `UPDATE custom_approval_requests SET status = 'approved' WHERE id = $1 AND company_id = $2`,
        [row.id, companyId]
      );
    }
    const upd = await client.query(
      `SELECT * FROM custom_approval_requests WHERE id = $1 AND company_id = $2`,
      [row.id, companyId]
    );
    return upd.rows[0];
  });

  if (outcomeRef.value) {
    await approvalEngine.dispatchPendingNotifications(companyId, outcomeRef.value);
  }

  return updatedRow;
};

module.exports = { list, create, submit };