// services/rfq/updateQuote.js
const ApiError = require('../../errors/ApiError');
const Rfq = require('../../models/Rfq');
const RfqQuote = require('../../models/RfqQuote');
const RfqQuoteItem = require('../../models/RfqQuoteItem');
const { withTenantTx } = require('../treasury/treasuryHelper');
const { prepareQuoteItems } = require('./helpers/quoteTotals');

async function updateQuote(companyId, userId, quoteId, payload) {
  return withTenantTx(companyId, userId, async (client) => {
    const quote = await RfqQuote.lockById(companyId, quoteId, client);
    if (!quote) throw new ApiError(404, 'عرض المورد غير موجود');
    if (!['invited', 'received', 'shortlisted'].includes(quote.status)) {
      throw new ApiError(400, `لا يمكن تعديل عرض في حالة "${quote.status}"`);
    }

    const rfq = await Rfq.lockById(companyId, quote.rfq_id, client);
    if (!rfq) throw new ApiError(404, 'RFQ المرتبط غير موجود');

    // تحديث الرأس
    if (payload.supplier_quote_ref !== undefined ||
        payload.valid_until !== undefined ||
        payload.notes !== undefined ||
        payload.delivery_lead_days !== undefined ||
        payload.payment_terms_days !== undefined) {
      await client.query(
        `UPDATE rfq_quotes SET
            supplier_quote_ref = COALESCE($1, supplier_quote_ref),
            valid_until = COALESCE($2, valid_until),
            delivery_lead_days = COALESCE($3, delivery_lead_days),
            payment_terms_days = COALESCE($4, payment_terms_days),
            notes = COALESCE($5, notes),
            updated_at = NOW()
          WHERE id = $6 AND company_id = $7`,
        [
          payload.supplier_quote_ref ?? null,
          payload.valid_until ?? null,
          payload.delivery_lead_days ?? null,
          payload.payment_terms_days ?? null,
          payload.notes ?? null,
          quoteId,
          companyId,
        ]
      );
    }

    // استبدال البنود إن أُرسلت
    if (Array.isArray(payload.items) && payload.items.length > 0) {
      const { prepared, totals } = await prepareQuoteItems(
        client, companyId, quote.rfq_id, payload.items
      );
      await RfqQuoteItem.deleteByQuote(companyId, quoteId, client);
      await RfqQuoteItem.insertMany(companyId, quoteId, prepared, client);
      await RfqQuote.updateTotals(companyId, quoteId, totals, client);
    }

    return RfqQuote.findById(companyId, quoteId, client);
  });
}

module.exports = updateQuote;