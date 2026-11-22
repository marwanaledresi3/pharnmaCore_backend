// services/return/submit.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const approvalEngine = require('../approvals/approvalEngineService');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');

async function submitReturnInTx(client, companyId, userId, ret) {
  const docType = ret.return_type === 'sales' ? 'sales_return' : 'purchase_return';
  const rate = Number(ret.exchange_rate) || 1;
  const amountBase = round2(Number(ret.total || 0) * rate);

  const outcome = await approvalEngine.submitDocument(
    companyId,
    userId,
    {
      document_type: docType,
      entity_table: 'returns',
      entity_id: ret.id,
      document_number: ret.return_number,
      title: `مرتجع ${ret.return_type === 'sales' ? 'بيع' : 'شراء'} ${ret.return_number}`,
      amount: amountBase,
      currency_id: ret.currency_id,
    },
    client
  );

  if (outcome.auto_approved) {
    await client.query(
      `UPDATE returns SET status = 'approved', updated_at = NOW() WHERE id = $1 AND company_id = $2`,
      [ret.id, companyId]
    );
  }
  return outcome;
}

const submit = async (companyId, userId, returnId) => {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const r = await client.query(
      `SELECT * FROM returns WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [returnId, companyId]
    );
    if (!r.rowCount) throw new ApiError(404, 'Return not found');
    const ret = r.rows[0];

    if (!['draft', 'returned_for_edit'].includes(ret.status)) {
      throw new ApiError(400, `لا يمكن إرسال مرتجع في حالة "${ret.status}"`);
    }

    approvalOutcome = await submitReturnInTx(client, companyId, userId, ret);
    const upd = await client.query(
      `SELECT id, return_number, status, approval_request_id FROM returns WHERE id = $1`,
      [returnId]
    );

    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    return {
      ...upd.rows[0],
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

module.exports = { submit, submitReturnInTx };