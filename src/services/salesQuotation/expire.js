// services/salesQuotation/expire.js
const ApiError = require('../../errors/ApiError');
const SalesQuotation = require('../../models/SalesQuotation');
const { withTenantTx } = require('../treasury/treasuryHelper');

/**
 * تحديث يدوي لحالة عرض منتهي الصلاحية إلى expired
 * (أو عبر job دوري يستدعي expireCompanyExpired)
 */
async function expire(companyId, userId, id) {
  return withTenantTx(companyId, userId, async (client) => {
    const expired = await SalesQuotation.markExpired(companyId, id, client);
    if (!expired) {
      throw new ApiError(400, 'لا يمكن تعليم العرض كمنتهي (تحقق من التاريخ والحالة)');
    }
    return SalesQuotation.findById(companyId, id, client);
  });
}

/**
 * تُستدعى من job دوري (مثلاً في jobs/cleanupReservations.js)
 * تُرجع عدد الصفوف المحدّثة
 */
async function expireAllExpired(companyId, client = null) {
  const run = async (c) => {
    const { rowCount } = await c.query(
      `UPDATE sales_quotations
          SET status = 'expired', updated_at = NOW()
        WHERE company_id = $1
          AND status IN ('draft', 'approved', 'sent', 'accepted')
          AND valid_until < CURRENT_DATE`,
      [companyId]
    );
    return rowCount;
  };

  if (client) return run(client);

  // بدون معاملة، نستخدم pool مباشرة (عملية idempotent)
  const { pool } = require('../../config/pool');
  const c = await pool.connect();
  try {
    return await run(c);
  } finally {
    c.release();
  }
}

module.exports = { expire, expireAllExpired };