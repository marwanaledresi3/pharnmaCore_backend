// services/rfq/addQuote.js
const ApiError = require('../../errors/ApiError');
const Rfq = require('../../models/Rfq');
const RfqQuote = require('../../models/RfqQuote');
const RfqQuoteItem = require('../../models/RfqQuoteItem');
const { withTenantTx } = require('../treasury/treasuryHelper');
const { prepareQuoteItems } = require('./helpers/quoteTotals');

/**
 * إضافة عرض مورد على RFQ
 */
async function addQuote(companyId, userId, rfqId, payload) {
  return withTenantTx(companyId, userId, async (client) => {
    const rfq = await Rfq.lockById(companyId, rfqId, client);
    if (!rfq) throw new ApiError(404, 'RFQ غير موجود');
    if (!['sent', 'evaluating'].includes(rfq.status)) {
      throw new ApiError(400, `لا يمكن إضافة عرض على RFQ في حالة "${rfq.status}"`);
    }

    if (!payload.supplier_id) throw new ApiError(400, 'supplier_id مطلوب');

    // تحقق المورد
    const sup = await client.query(
      `SELECT id FROM suppliers WHERE id = $1 AND company_id = $2 LIMIT 1`,
      [payload.supplier_id, companyId]
    );
    if (!sup.rowCount) throw new ApiError(400, 'المورد غير موجود في هذه الشركة');

    // منع ازدواج عرض المورد
    const dup = await client.query(
      `SELECT id FROM rfq_quotes WHERE rfq_id = $1 AND supplier_id = $2 AND company_id = $3`,
      [rfqId, payload.supplier_id, companyId]
    );
    if (dup.rowCount) {
      throw new ApiError(409, 'يوجد عرض سابق لهذا المورد على نفس RFQ');
    }

    // العملة
    const currencyId = payload.currency_id || rfq.currency_id;
    if (payload.currency_id) {
      const c = await client.query(`SELECT id FROM currencies WHERE id = $1`, [payload.currency_id]);
      if (!c.rowCount) throw new ApiError(400, 'العملة غير موجودة');
    }

    // تجهيز البنود
    const { prepared, totals } = await prepareQuoteItems(client, companyId, rfqId, payload.items);

    // إنشاء رأس العرض
    const quote = await RfqQuote.createHeader(companyId, {
      rfq_id: rfqId,
      supplier_id: payload.supplier_id,
      supplier_quote_ref: payload.supplier_quote_ref || null,
      quote_date: payload.quote_date || new Date().toISOString().slice(0, 10),
      valid_until: payload.valid_until || null,
      currency_id: currencyId,
      exchange_rate: Number(payload.exchange_rate ?? 1),
      delivery_lead_days: Number(payload.delivery_lead_days ?? 0),
      payment_terms_days: Number(payload.payment_terms_days ?? 30),
      subtotal: totals.subtotal,
      discount_rate: totals.discount_rate,
      discount_amount: totals.discount_amount,
      tax_total: totals.tax_total,
      total: totals.total,
      status: 'received',
      notes: payload.notes || null,
      created_by: userId,
    }, client);

    await RfqQuoteItem.insertMany(companyId, quote.id, prepared, client);

    // إذا كان RFQ في حالة sent، نحدّثه إلى evaluating
    if (rfq.status === 'sent') {
      await Rfq.setStatus(companyId, rfqId, 'evaluating', {}, client);
    }

    return RfqQuote.findById(companyId, quote.id, client);
  });
}

module.exports = addQuote;