// services/salesQuotation/helpers/totals.js
const { round2 } = require('../../treasury/treasuryHelper');

/**
 * يحسب line_total و net_unit_price لكل بند، ثم subtotal/discount/tax/total للعرض.
 * - line_total = net_unit_price * (quantity) + tax_amount
 *   حيث net_unit_price = unit_price * (1 - discount_rate/100)
 * - discount_amount = quantity * unit_price * discount_rate/100
 * - tax_amount = (quantity * net_unit_price) * tax_rate/100
 */
function computeLine(it) {
  const gross = round2(Number(it.quantity) * Number(it.unit_price));
  const discountAmount = round2(gross * (Number(it.discount_rate ?? 0) / 100));
  const netUnitPrice = round2(Number(it.unit_price) * (1 - Number(it.discount_rate ?? 0) / 100));
  const net = round2(Number(it.quantity) * netUnitPrice);
  const taxAmount = round2(net * (Number(it.tax_rate ?? 0) / 100));
  const lineTotal = round2(net + taxAmount);

  return {
    ...it,
    discount_amount: discountAmount,
    net_unit_price: netUnitPrice,
    tax_amount: taxAmount,
    line_total: lineTotal,
  };
}

/**
 * @param preparedItems - ناتج prepareItems
 * @param headerDiscountAmount - خصم إجمالي على مستوى الرأس (اختياري)
 * @returns { items, totals }
 */
function computeTotals(preparedItems, headerDiscountAmount = 0) {
  const items = preparedItems.map(computeLine);

  let subtotal = 0;
  let lineDiscount = 0;
  let taxTotal = 0;

  for (const it of items) {
    subtotal = round2(subtotal + (Number(it.quantity) * Number(it.unit_price)));
    lineDiscount = round2(lineDiscount + it.discount_amount);
    taxTotal = round2(taxTotal + it.tax_amount);
  }

  const headerDisc = round2(Math.max(0, Number(headerDiscountAmount) || 0));
  const discountAmount = round2(lineDiscount + headerDisc);
  const discountRate = subtotal > 0
    ? round2((discountAmount / subtotal) * 100)
    : 0;
  const total = round2(subtotal - discountAmount + taxTotal);

  return {
    items,
    totals: {
      subtotal,
      discount_rate: discountRate,
      discount_amount: discountAmount,
      tax_total: taxTotal,
      total,
    },
  };
}

module.exports = { computeTotals, computeLine };