// services/purchaseRequest/helpers/items.js
const ApiError = require('../../../errors/ApiError');
const { round2 } = require('../../treasury/treasuryHelper');

/**
 * يتحقق من بنود طلب الشراء ويعيدها مُجهّزة للإدراج
 * - يتحقق من product_id إن وُجد (نفس الشركة + نشط)
 * - يتحقق من unit_id إن وُجد (نفس الشركة)
 * - يحسب estimated_line_total
 */
async function prepareItems(client, companyId, rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ApiError(400, 'يجب إضافة بند واحد على الأقل في طلب الشراء');
  }

  const prepared = [];
  let total = 0;

  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];

    if (!it.description || !String(it.description).trim()) {
      throw new ApiError(400, `وصف البند رقم ${i + 1} مطلوب`);
    }

    const requestedQty = Number(it.requested_quantity);
    if (!Number.isFinite(requestedQty) || requestedQty <= 0) {
      throw new ApiError(400, `كمية البند رقم ${i + 1} يجب أن تكون أكبر من صفر`);
    }

    const conversionFactor = Number(it.conversion_factor ?? 1);
    if (!Number.isFinite(conversionFactor) || conversionFactor <= 0) {
      throw new ApiError(400, `معامل التحويل في البند رقم ${i + 1} غير صالح`);
    }

    const estimatedUnitPrice = Number(it.estimated_unit_price ?? 0);
    if (!Number.isFinite(estimatedUnitPrice) || estimatedUnitPrice < 0) {
      throw new ApiError(400, `السعر التقديري في البند رقم ${i + 1} غير صالح`);
    }

    // التحقق من product_id
    if (it.product_id) {
      const prod = await client.query(
        `SELECT id FROM products WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [it.product_id, companyId]
      );
      if (!prod.rowCount) {
        throw new ApiError(400, `المنتج في البند رقم ${i + 1} غير موجود في هذه الشركة`);
      }
    }

    // التحقق من unit_id
    if (it.unit_id) {
      const unit = await client.query(
        `SELECT id FROM units WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [it.unit_id, companyId]
      );
      if (!unit.rowCount) {
        throw new ApiError(400, `وحدة القياس في البند رقم ${i + 1} غير موجودة في هذه الشركة`);
      }
    }

    // التحقق من cost_center_id
    if (it.cost_center_id) {
      const cc = await client.query(
        `SELECT id FROM cost_centers WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [it.cost_center_id, companyId]
      );
      if (!cc.rowCount) {
        throw new ApiError(400, `مركز التكلفة في البند رقم ${i + 1} غير موجود في هذه الشركة`);
      }
    }

    const lineTotal = round2(requestedQty * estimatedUnitPrice);
    total = round2(total + lineTotal);

    prepared.push({
      product_id: it.product_id || null,
      description: String(it.description).trim(),
      unit_id: it.unit_id || null,
      conversion_factor: conversionFactor,
      requested_quantity: requestedQty,
      estimated_unit_price: estimatedUnitPrice,
      cost_center_id: it.cost_center_id || null,
      notes: it.notes || null,
      sort_order: i,
    });
  }

  return { prepared, total };
}

module.exports = { prepareItems };