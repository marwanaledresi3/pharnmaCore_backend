// services/salesQuotation/helpers/items.js
const ApiError = require('../../../errors/ApiError');

/**
 * يتحقق من بنود عرض السعر ويعيدها مُجهّزة (بدون حساب الإجماليات هنا — انظر totals.js)
 */
async function prepareItems(client, companyId, rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ApiError(400, 'يجب إضافة بند واحد على الأقل في عرض السعر');
  }

  const prepared = [];

  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];

    if (!it.product_id) {
      throw new ApiError(400, `product_id مطلوب في البند رقم ${i + 1}`);
    }

    const prod = await client.query(
      `SELECT id FROM products WHERE id = $1 AND company_id = $2 LIMIT 1`,
      [it.product_id, companyId]
    );
    if (!prod.rowCount) {
      throw new ApiError(400, `المنتج في البند رقم ${i + 1} غير موجود في هذه الشركة`);
    }

    const qty = Number(it.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new ApiError(400, `كمية البند رقم ${i + 1} يجب أن تكون أكبر من صفر`);
    }

    const bonusQty = Number(it.bonus_quantity ?? 0);
    if (!Number.isFinite(bonusQty) || bonusQty < 0) {
      throw new ApiError(400, `الكمية الإضافية في البند رقم ${i + 1} غير صالحة`);
    }

    const conv = Number(it.conversion_factor ?? 1);
    if (!Number.isFinite(conv) || conv <= 0) {
      throw new ApiError(400, `معامل التحويل في البند رقم ${i + 1} غير صالح`);
    }

    const unitPrice = Number(it.unit_price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new ApiError(400, `سعر الوحدة في البند رقم ${i + 1} غير صالح`);
    }

    const discRate = Number(it.discount_rate ?? 0);
    if (!Number.isFinite(discRate) || discRate < 0 || discRate > 100) {
      throw new ApiError(400, `نسبة الخصم في البند رقم ${i + 1} يجب أن تكون بين 0 و100`);
    }

    const taxRate = Number(it.tax_rate ?? 0);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      throw new ApiError(400, `نسبة الضريبة في البند رقم ${i + 1} يجب أن تكون بين 0 و100`);
    }

    if (it.unit_id) {
      const u = await client.query(
        `SELECT id FROM units WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [it.unit_id, companyId]
      );
      if (!u.rowCount) throw new ApiError(400, `وحدة القياس في البند رقم ${i + 1} غير موجودة`);
    }

    if (it.cost_center_id) {
      const cc = await client.query(
        `SELECT id FROM cost_centers WHERE id = $1 AND company_id = $2 LIMIT 1`,
        [it.cost_center_id, companyId]
      );
      if (!cc.rowCount) throw new ApiError(400, `مركز التكلفة في البند رقم ${i + 1} غير موجود`);
    }

    prepared.push({
      product_id: it.product_id,
      description: it.description || null,
      unit_id: it.unit_id || null,
      conversion_factor: conv,
      quantity: qty,
      bonus_quantity: bonusQty,
      unit_price: unitPrice,
      discount_rate: discRate,
      tax_rate: taxRate,
      cost_center_id: it.cost_center_id || null,
      sort_order: i,
    });
  }

  return prepared;
}

module.exports = { prepareItems };