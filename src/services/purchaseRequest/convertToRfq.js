// services/purchaseRequest/convertToRfq.js
const ApiError = require('../../errors/ApiError');
const PurchaseRequest = require('../../models/PurchaseRequest');
const NumberingService = require('../numberingService');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * تحويل طلب شراء معتمد إلى RFQ (مسودة)
 * - يُنشئ سجل rfqs + rfq_items من purchase_request_items
 * - يحدّث حالة طلب الشراء إلى 'rfq_created'
 * - يعيد الـ RFQ المنشأ (مع بنوده)
 */
async function convertToRfq(companyId, userId, prId, options = {}) {
  return withTenantTx(companyId, userId, async (client) => {
    const pr = await PurchaseRequest.lockById(companyId, prId, client);
    if (!pr) throw new ApiError(404, 'طلب الشراء غير موجود');
    if (pr.status !== 'approved') {
      throw new ApiError(400, `لا يمكن تحويل طلب شراء في حالة "${pr.status}" إلى RFQ (يجب أن يكون معتمداً)`);
    }

    // منع الإنشاء المزدوج
    const existing = await client.query(
      `SELECT id FROM rfqs
        WHERE purchase_request_id = $1 AND company_id = $2
          AND status NOT IN ('cancelled')
        LIMIT 1`,
      [prId, companyId]
    );
    if (existing.rowCount) {
      throw new ApiError(409, 'يوجد RFQ نشط بالفعل مرتبط بهذا الطلب');
    }

    // بنود طلب الشراء
    const { rows: prItems } = await client.query(
      `SELECT * FROM purchase_request_items
        WHERE purchase_request_id = $1 AND company_id = $2
        ORDER BY sort_order ASC, created_at ASC`,
      [prId, companyId]
    );
    if (!prItems.length) {
      throw new ApiError(400, 'طلب الشراء بدون بنود، لا يمكن تحويله إلى RFQ');
    }

    // رقم RFQ
    const rfqNumber = await NumberingService.next(client, companyId, 'rfq', {
      prefix: 'RFQ-',
      pad: 4,
    });

    // إنشاء رأس RFQ
    const rfqRes = await client.query(
      `INSERT INTO rfqs (
         company_id, rfq_number, rfq_date, submission_deadline,
         purchase_request_id, branch_id, warehouse_id, cost_center_id, project_id,
         currency_id, title, terms, notes, status, created_by
       )
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'draft',$14)
       RETURNING *`,
      [
        companyId,
        rfqNumber,
        options.rfq_date || new Date().toISOString().slice(0, 10),
        options.submission_deadline || null,
        prId,
        pr.branch_id || null,
        pr.warehouse_id || null,
        pr.cost_center_id || null,
        pr.project_id || null,
        pr.currency_id,
        options.title || `RFQ بناءً على طلب الشراء ${pr.request_number}`,
        options.terms || null,
        options.notes || null,
        userId,
      ]
    );
    const rfq = rfqRes.rows[0];

    // بنود RFQ
    for (let i = 0; i < prItems.length; i++) {
      const it = prItems[i];
      await client.query(
        `INSERT INTO rfq_items (
           company_id, rfq_id, pr_item_id, product_id, description,
           unit_id, conversion_factor, quantity, sort_order, notes
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          companyId,
          rfq.id,
          it.id,
          it.product_id || null,
          it.description,
          it.unit_id || null,
          it.conversion_factor,
          it.requested_quantity - it.ordered_quantity,
          i,
          it.notes || null,
        ]
      );
    }

    // تحديث حالة طلب الشراء
    await PurchaseRequest.setStatus(companyId, prId, 'rfq_created', {}, client);

    // إعادة RFQ كاملاً
    const rfqFull = await client.query(
      `SELECT * FROM rfqs WHERE id = $1 AND company_id = $2`,
      [rfq.id, companyId]
    );
    const itemsFull = await client.query(
      `SELECT * FROM rfq_items WHERE rfq_id = $1 AND company_id = $2 ORDER BY sort_order`,
      [rfq.id, companyId]
    );

    return { ...rfqFull.rows[0], items: itemsFull.rows };
  });
}

module.exports = convertToRfq;