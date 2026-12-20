// middlewares/authMiddleware.js
const { verifyToken } = require('../utils/jwt');
const ApiError = require('../errors/ApiError');
const asyncHandler = require('../utils/asyncHandler');
const User = require('../models/User');
const { pool } = require('../config/pool');

// ═══════════════════════════════════════════════════════════════
// PROVISIONING GUARD — إعدادات
// ═══════════════════════════════════════════════════════════════

/**
 * المسارات المسموحة أثناء provisioning.
 * تُطابَق بـ req.method + req.originalUrl (بدون query string).
 *
 * ⚠️ أي مسار جديد يُضاف هنا يجب أن يكون:
 *   - آمناً للوصول قبل اكتمال التهيئة
 *   - لا يعتمد على بيانات لم تُنشأ بعد (أدوار، دليل حسابات، ...)
 */
const PROVISIONING_ALLOWED_ROUTES = [
  // حالة التهيئة
  { method: 'GET',  pattern: /^\/api\/v1\/provisioning\/[^/]+\/status$/ },
  // إعادة المحاولة (للمالك بعد فشل نهائي)
  { method: 'POST', pattern: /^\/api\/v1\/provisioning\/[^/]+\/retry$/ },
  // تحديث الـ token بعد اكتمال التهيئة
  { method: 'POST', pattern: /^\/api\/v1\/auth\/refresh-provisioning-token$/ },
  // تسجيل الخروج
  { method: 'POST', pattern: /^\/api\/v1\/auth\/logout$/ },
  // معلومات المستخدم (نسخة مختصرة)
  { method: 'GET',  pattern: /^\/api\/v1\/auth\/me$/ },
];

/**
 * هل المسار الحالي مسموح أثناء provisioning؟
 */
const isProvisioningAllowed = (req) => {
  const url = req.originalUrl.split('?')[0];
  return PROVISIONING_ALLOWED_ROUTES.some(
    (r) => r.method === req.method && r.pattern.test(url)
  );
};

/**
 * يقرأ provisioning_status من DB.
 * - null → شركة قديمة بلا مهمة (نعتبرها مكتملة)
 * - 'pending'/'processing'/'failed' → محجوبة
 * - 'completed' → مسموح
 */
const getProvisioningStatus = async (companyId) => {
  if (!companyId) return null;
  const r = await pool.query(
    `SELECT status FROM company_provisioning_jobs
     WHERE company_id = $1 AND job_type = 'initial_bootstrap'
     LIMIT 1`,
    [companyId]
  );
  return r.rowCount ? r.rows[0].status : null;
};

// ═══════════════════════════════════════════════════════════════
// AUTHENTICATE (مع provisioningGuard مدمج)
// ═══════════════════════════════════════════════════════════════

/**
 * يتحقق من JWT ويُحمّل:
 *   - req.user = بيانات المستخدم + roles + permissions
 *   - req.user._token_scope = 'full' | 'provisioning'
 *   - req.user.employee_id = (إن كان مرتبطاً بموظف نشط)
 *
 * ⚠️ يمنع الوصول لمسارات ERP إذا كانت الشركة قيد التجهيز
 *    (ما عدا المسارات في PROVISIONING_ALLOWED_ROUTES).
 */
const authenticate = asyncHandler(async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    throw new ApiError(401, 'Missing or invalid authorization header');
  }

  const token = header.split(' ')[1];
  let payload;
  try {
    payload = verifyToken(token);
  } catch {
    throw new ApiError(401, 'Invalid or expired token');
  }

  const user = await User.findByIdWithRoles(payload.sub);
  if (!user) throw new ApiError(401, 'User not found');
  if (!user.is_active) throw new ApiError(403, 'User is inactive');

  // ⬇️ 1) تمييز provisioning token من full token
  user._token_scope = payload.scope || 'full';

  // ⬇️ 2) فحص حالة التهيئة (إلا للمسارات المسموحة)
    if (user.company_id && !isProvisioningAllowed(req)) {
    const provStatus = await getProvisioningStatus(user.company_id);
    if (provStatus !== null && provStatus !== 'completed') {
      throw new ApiError(
        403,
        'الشركة قيد التجهيز — لا يمكن الوصول لهذا المسار بعد',
        {
          code: 'PROVISIONING_IN_PROGRESS',
          provisioning_status: provStatus,
        }
      );
    }
  
  }

  // ⬇️ 3) إضافة employee_id (إن وُجد)
  if (user.company_id) {
    try {
      const { rows } = await pool.query(
        `SELECT id FROM employees
          WHERE user_id = $1
            AND company_id = $2
            AND status IN ('active', 'on_leave')
          LIMIT 1`,
        [user.id, user.company_id]
      );
      if (rows[0]) {
        user.employee_id = rows[0].id;
      }
    } catch (e) {
      // لا نُفشل الطلب — فقط نُسجّل
      console.error('[authMiddleware] attachEmployeeId failed:', e.message);
    }
  }

  req.user = user;
  next();
});

// ═══════════════════════════════════════════════════════════════
// REQUIRE COMPANY
// ═══════════════════════════════════════════════════════════════

const requireCompany = (req, res, next) => {
  if (!req.user.company_id) {
    return next(new ApiError(400, 'This operation requires a company context'));
  }
  next();
};

// ═══════════════════════════════════════════════════════════════
// AUTHORIZE
// ═══════════════════════════════════════════════════════════════

const authorize = (...requiredPerms) => (req, res, next) => {
  // Owner يتخطى كل الفحوصات
  if ((req.user.roles || []).includes('Owner')) return next();

  const perms = req.user.permissions || [];
  const ok = requiredPerms.every((p) => perms.includes(p));
  if (!ok) return next(new ApiError(403, 'Insufficient permissions'));
  next();
};

const requireOwner = (req, res, next) => {
  const roles = Array.isArray(req.user?.roles) ? req.user.roles : [];
  const isOwner = roles.some((role) => {
    const name = typeof role === 'string' ? role : role?.name;
    return typeof name === 'string' && name.toLowerCase() === 'owner';
  });
  if (!isOwner) return next(new ApiError(403, 'Owner privileges required'));
  next();
};

// ═══════════════════════════════════════════════════════════════
// USER TYPE
// ═══════════════════════════════════════════════════════════════

const requireInternal = (req, res, next) => {
  if (req.user.user_type !== 'internal') {
    return next(new ApiError(403, 'This endpoint is for internal users only'));
  }
  next();
};

const requireExternal = (req, res, next) => {
  if (req.user.user_type !== 'external') {
    return next(new ApiError(403, 'This endpoint is for external users only'));
  }
  next();
};

// ═══════════════════════════════════════════════════════════════
// REQUIRE EMPLOYEE
// ═══════════════════════════════════════════════════════════════

/**
 * يتأكد أن المستخدم مرتبط بموظف.
 * يُستخدم في endpoints التي تتطلب employee_id (مثل /payroll/my-payslips).
 */
const requireEmployee = (req, res, next) => {
  if (!req.user.employee_id) {
    return next(new ApiError(
      403,
      'هذا الحساب غير مرتبط بموظف — لا يمكن الوصول لهذه البيانات'
    ));
  }
  next();
};

// ═══════════════════════════════════════════════════════════════
// IS EMPLOYEE (مقيّد)
// ═══════════════════════════════════════════════════════════════

/**
 * helper للاستخدام داخل الـ controllers:
 * هل المستخدم مقيّد بموظفه فقط؟
 *
 * يُرجع true إذا:
 *   - مرتبط بموظف (employee_id موجود)
 *   - وليس لديه صلاحية "view_all" المطلوبة
 *
 * @param {Request} req
 * @param {string} viewAllPermission - مثل 'leave_requests.view_all'
 * @returns {boolean}
 */
const isRestrictedToOwn = (req, viewAllPermission) => {
  if (!req.user?.employee_id) return false;  // ليس موظفاً — لا تقييد
  const perms = req.user.permissions || [];
  return !perms.includes(viewAllPermission);
};

// ═══════════════════════════════════════════════════════════════
// EXPORTS
// ═══════════════════════════════════════════════════════════════

module.exports = {
  authenticate,
  requireCompany,
  authorize,
  requireOwner,
  requireInternal,
  requireExternal,
  requireEmployee,
  isRestrictedToOwn,
  // تصدير للمساعدة في الاختبار والـ routes
  isProvisioningAllowed,
  getProvisioningStatus,
  PROVISIONING_ALLOWED_ROUTES,
};