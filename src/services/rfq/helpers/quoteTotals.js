// services/rfq/helpers/quoteTotals.js
const ApiError = require('../../../errors/ApiError');
const { round2 } = require('../../treasury/treasuryHelper');

/**
 * يتحقق من بنود عرض المورد ويحسب الإجماليات
 * - quantity: كمية عرض المورد (يمكن أن تكون ≤ rfq_item.quantity لدعم التوريد الجزئي)
 * - unit_price, discount_rate, tax_rate
 * - يحسب line_total و subtotal/discount/tax/total للعرض
 */
async function prepareQuoteItems(client, companyId, rfqId, rawItems) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw new ApiError(400, 'يجب إضافة بند واحد على الأقل في عرض المورد');
  }

  const prepared = [];
  let subtotal = 0;
  let totalDiscount = 0;
  let totalTax = 0;

  for (let i = 0; i < rawItems.length; i++) {
    const it = rawItems[i];

    if (!it.rfq_item_id) {
      throw new ApiError(400, `rfq_item_id مفقود في البند رقم ${i + 1}`);
    }

    // التحقق من انتماء البند لنفس RFQ
    const check = await client.query(
      `SELECT id, product_id, quantity FROM rfq_items
        WHERE id = $1 AND rfq_id = $2 AND company_id = $3`,
      [it.rfq_item_id, rfqId, companyId]
    );
    if (!check.rowCount) {
      throw new ApiError(400, `البند رقم ${i + 1} لا ينتمي لهذا RFQ`);
    }

    const qty = Number(it.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new ApiError(400, `كمية البند رقم ${i + 1} غير صالحة`);
    }
    const unitPrice = Number(it.unit_price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      throw new ApiError(400, `سعر الوحدة في البند رقم ${i + 1} غير صالح`);
    }
    const discountRate = Number(it.discount_rate ?? 0);
    if (!Number.isFinite(discountRate) || discountRate < 0 || discountRate > 100) {
      throw new ApiError(400, `نسبة الخصم في البند رقم ${i + 1} يجب أن تكون بين 0 و100`);
    }
    const taxRate = Number(it.tax_rate ?? 0);
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
      throw new ApiError(400, `نسبة الضريبة في البند رقم ${i + 1} يجب أن تكون بين 0 و100`);
    }

    const gross = round2(qty * unitPrice);
    const discountAmount = round2(gross * (discountRate / 100));
    const net = round2(gross - discountAmount);
    const taxAmount = round2(net * (taxRate / 100));
    const lineTotal = round2(net + taxAmount);

    subtotal = round2(subtotal + gross);
    totalDiscount = round2(totalDiscount + discountAmount);
    totalTax = round2(totalTax + taxAmount);

    prepared.push({
      rfq_item_id: it.rfq_item_id,
      product_id: it.product_id || check.rows[0].product_id || null,
      quantity: qty,
      unit_price: unitPrice,
      discount_rate: discountRate,
      discount_amount: discountAmount,
      tax_rate: taxRate,
      tax_amount: taxAmount,
      line_total: lineTotal,
      notes: it.notes || null,
    });
  }

  const total = round2(subtotal - totalDiscount + totalTax);

  return {
    prepared,
    totals: {
      subtotal,
      discount_rate: 0, // يُترك 0 ويُحسب المبلغ، أو يمكن اشتقاق النسبة
      discount_amount: totalDiscount,
      tax_total: totalTax,
      total,
    },
  };
}

module.exports = { prepareQuoteItems };