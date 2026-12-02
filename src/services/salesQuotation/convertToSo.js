// services/salesQuotation/convertToSo.js
const ApiError = require('../../errors/ApiError');
const SalesQuotation = require('../../models/SalesQuotation');
const NumberingService = require('../numberingService');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * تحويل عرض سعر إلى أمر بيع (Draft SO)
 *
 * يستدعي public.fn_convert_quotation_to_sales_order(uuid, varchar, uuid)
 * - يتحقق من الحالة والقيم
 * - يُنشئ SO + items
 * - يُحدّث sales_quotations.status = 'converted' و converted_sales_order_id
 */
async function convertToSo(companyId, userId, quotationId, options = {}) {
  return withTenantTx(companyId, userId, async (client) => {
    const sq = await SalesQuotation.lockById(companyId, quotationId, client);
    if (!sq) throw new ApiError(404, 'عرض السعر غير موجود');

    if (['converted', 'rejected', 'cancelled', 'expired', 'pending_approval', 'returned_for_edit'].includes(sq.status)
        || sq.converted_sales_order_id) {
      throw new ApiError(400, `لا يمكن تحويل عرض في حالة "${sq.status}"`);
    }

    if (!sq.customer_id) {
      throw new ApiError(400, 'عرض السعر يجب أن يكون مرتبطاً بعميل قبل التحويل إلى أمر بيع');
    }

    // توليد رقم SO
    const soNumber = await NumberingService.next(client, companyId, 'sales_order', {
      prefix: options.so_prefix || 'SO-',
      pad: 4,
    });

    // استدعاء دالة DB
    const r = await client.query(
      `SELECT public.fn_convert_quotation_to_sales_order($1, $2, $3) AS so_id`,
      [quotationId, soNumber, userId]
    );
    const soId = r.rows[0].so_id;

    const sqFull = await SalesQuotation.findById(companyId, quotationId, client);
    const so = await client.query(
      `SELECT * FROM sales_orders WHERE id = $1 AND company_id = $2`,
      [soId, companyId]
    );

    return {
      sales_quotation: sqFull,
      sales_order: so.rows[0] || null,
      sales_order_id: soId,
    };
  });
}

module.exports = convertToSo;