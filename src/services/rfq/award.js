// services/rfq/award.js
const ApiError = require('../../errors/ApiError');
const Rfq = require('../../models/Rfq');
const RfqQuote = require('../../models/RfqQuote');
const NumberingService = require('../numberingService');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * ترسية عرض مورد وتحويله إلى أمر شراء (Draft PO)
 *
 * يعتمد على دالة قاعدة البيانات: public.fn_convert_rfq_quote_to_po(uuid, varchar, uuid)
 * - تتحقق من الحالات
 * - تُنشئ PO + items
 * - تُحدّث ordered_quantity في بنود PR
 * - تضع is_winner وتُرفض البقية
 * - تُحدّث RFQ → awarded, PR → ordered/partially_ordered
 */
async function award(companyId, userId, rfqId, quoteId, options = {}) {
  return withTenantTx(companyId, userId, async (client) => {
    const rfq = await Rfq.lockById(companyId, rfqId, client);
    if (!rfq) throw new ApiError(404, 'RFQ غير موجود');
    if (['awarded', 'closed', 'cancelled'].includes(rfq.status) || rfq.awarded_quote_id) {
      throw new ApiError(400, `لا يمكن ترسية RFQ في حالة "${rfq.status}"`);
    }

    const quote = await RfqQuote.lockById(companyId, quoteId, client);
    if (!quote) throw new ApiError(404, 'عرض المورد غير موجود');
    if (quote.rfq_id !== rfqId) throw new ApiError(400, 'العرض لا ينتمي لهذا RFQ');
    if (!['received', 'shortlisted'].includes(quote.status)) {
      throw new ApiError(400, `لا يمكن ترسية عرض في حالة "${quote.status}"`);
    }

    // توليد رقم PO
    const poNumber = await NumberingService.next(client, companyId, 'purchase_order', {
      prefix: options.po_prefix || 'PO-',
      pad: 4,
    });

    // استدعاء دالة DB
    const r = await client.query(
      `SELECT public.fn_convert_rfq_quote_to_po($1, $2, $3) AS po_id`,
      [quoteId, poNumber, userId]
    );
    const poId = r.rows[0].po_id;

    // إعادة RFQ + PO المنشأ
    const rfqFull = await Rfq.findById(companyId, rfqId, client);
    const po = await client.query(
      `SELECT * FROM purchase_orders WHERE id = $1 AND company_id = $2`,
      [poId, companyId]
    );

    return {
      rfq: rfqFull,
      purchase_order: po.rows[0] || null,
      purchase_order_id: poId,
    };
  });
}

module.exports = award;