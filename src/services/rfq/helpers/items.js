// services/rfq/helpers/items.js
const ApiError = require('../../../errors/ApiError');

/**
 * يتحقق من بنود RFQ ويعيدها مُجهّزة
 */
async function prepareItems(client, companyId, rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ApiError(400, 'يجب إضافة بند واحد على الأقل في RFQ');
  }

  const prepared = [];

  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];

    if (!it.description || !String(it.description).trim()) {
      throw new ApiError(400, `وصف البند رقم ${i + 1} مطلوب`);
    }

    const qty = Number(it.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new ApiError(400, `كمية البند رقم ${i + 1} يجب أن تكون أكبر من صفر`);
    }

    const conv = Number(it.conversion_factor ?? 1);
    if (!Number.isFinite(conv) || conv <= 0) {
      throw new ApiError(400, `معامل التحويل في البند رقم ${i + 1} غير صالح`);
    }

    if (it.product_id) {
      const p = await client.query(
        `SELECT id FROM products WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [it.product_id, companyId]
      );
      if (!p.rowCount) throw new ApiError(400, `المنتج في البند رقم ${i + 1} غير موجود`);
    }
    if (it.unit_id) {
      const u = await client.query(
        `SELECT id FROM units WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [it.unit_id, companyId]
      );
      if (!u.rowCount) throw new ApiError(400, `وحدة القياس في البند رقم ${i + 1} غير موجودة`);
    }
    if (it.pr_item_id) {
      const pri = await client.query(
        `SELECT id FROM purchase_request_items WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [it.pr_item_id, companyId]
      );
      if (!pri.rowCount) throw new ApiError(400, `بند طلب الشراء في البند رقم ${i + 1} غير موجود`);
    }

    prepared.push({
      pr_item_id: it.pr_item_id || null,
      product_id: it.product_id || null,
      description: String(it.description).trim(),
      unit_id: it.unit_id || null,
      conversion_factor: conv,
      quantity: qty,
      sort_order: i,
      notes: it.notes || null,
    });
  }

  return prepared;
}

module.exports = { prepareItems };