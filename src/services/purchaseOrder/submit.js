// services/purchaseOrder/submit.js
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const approvalEngine = require('../approvals/approvalEngineService');
const { setTenantContext, round2 } = require('../treasury/treasuryHelper');

async function submitPurchaseOrderInTx(client, companyId, userId, order) {
  const rate = Number(order.exchange_rate) > 0 ? Number(order.exchange_rate) : 1;
  const amountBase = round2(Number(order.total || 0) * rate);

  const outcome = await approvalEngine.submitDocument(
    companyId,
    userId,
    {
      document_type: 'purchase_order',
      entity_table: 'purchase_orders',
      entity_id: order.id,
      document_number: order.order_number,
      title: `أمر شراء ${order.order_number}`,
      amount: amountBase,
      currency_id: order.currency_id,
      payment_type: order.payment_type,
      discount_rate: Number(order.discount_rate || 0),
      metadata: {
        supplier_id: order.supplier_id,
        cash_register_id: order.cash_register_id,
        project_id: order.project_id || null,
      },
    },
    client
  );

  if (outcome.auto_approved) {
    await client.query(
      `UPDATE purchase_orders
       SET status = 'approved', approved_by = $1, approved_at = NOW(), updated_at = NOW()
       WHERE id = $2 AND company_id = $3`,
      [userId, order.id, companyId]
    );
  }
  return outcome;
}

async function submit(companyId, userId, orderId) {
  const client = await pool.connect();
  let approvalOutcome = null;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);

    const r = await client.query(
      `SELECT * FROM purchase_orders WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [orderId, companyId]
    );
    if (!r.rowCount) throw new ApiError(404, 'Purchase order not found');
    const order = r.rows[0];

    if (order.supplier_company_id) {
      throw new ApiError(400, 'أوامر الشراء الشبكية (B2B) تُرسل تلقائياً لموافقة شركة المورد');
    }
    if (!['draft', 'returned_for_edit'].includes(order.status)) {
      throw new ApiError(400, `لا يمكن إرسال أمر شراء في حالة "${order.status}"`);
    }

    approvalOutcome = await submitPurchaseOrderInTx(client, companyId, userId, order);
    const updated = await client.query(
      `SELECT id, order_number, status, approval_request_id FROM purchase_orders WHERE id = $1`,
      [orderId]
    );

    await client.query('COMMIT');
    await approvalEngine.dispatchPendingNotifications(companyId, approvalOutcome);
    return {
      ...updated.rows[0],
      auto_approved: approvalOutcome.auto_approved,
      approval_request: approvalOutcome.request,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { submit, submitPurchaseOrderInTx };