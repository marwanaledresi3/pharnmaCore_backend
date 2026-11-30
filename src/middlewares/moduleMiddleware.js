// middlewares/moduleMiddleware.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const asyncHandler = require('../utils/asyncHandler');

/**
 * يتحقق من أن الوحدة مفعلة للشركة الحالية عبر fn_is_module_enabled
 * الاستخدام: router.use(authenticate, requireCompany, requireModule('manufacturing'));
 */
const requireModule = (moduleCode) =>
  asyncHandler(async (req, res, next) => {
    const companyId = req.user?.company_id;
    if (!companyId) {
      throw new ApiError(400, 'This operation requires a company context');
    }

    const { rows } = await pool.query(
      `SELECT public.fn_is_module_enabled($1, $2) AS enabled`,
      [companyId, moduleCode]
    );

    if (!rows[0]?.enabled) {
      throw new ApiError(
        403,
        `الوحدة (${moduleCode}) غير مفعلة لهذه الشركة. يرجى تفعيلها من إعدادات الوحدات.`
      );
    }

    next();
  });

module.exports = { requireModule };