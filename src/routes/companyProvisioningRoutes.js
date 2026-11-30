// routes/companyProvisioningRoutes.js
const router = require('express').Router();
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const { authenticate } = require('../middlewares/authMiddleware');
const companyProvisioningService = require('../services/companyProvisioningService');

// ═══════════════════════════════════════════════════════════════════════════
// GET /api/v1/provisioning/:companyId/status
// ═══════════════════════════════════════════════════════════════════════════

/**
 * يعيد حالة التهيئة للشركة + قائمة الخطوات + نسبة التقدم.
 * - متاح للمستخدم المالك للشركة فقط.
 * - متاح أثناء provisioning (مضاف إلى PROVISIONING_ALLOWED_ROUTES).
 */
router.get(
  '/:companyId/status',
  authenticate,
  asyncHandler(async (req, res) => {
    const companyId = req.params.companyId;

    // منع caching — الحالة تتغير كل ثوانٍ
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    if (req.user.company_id !== companyId) {
      throw new ApiError(403, 'You can only view your own company provisioning status');
    }

    const status = await companyProvisioningService.getJobStatus(companyId);

    if (!status) {
      return res.json({
        success: true,
        data: {
          company_id: companyId,
          status: 'completed',
          progress: { completed_steps: 0, total_steps: 0, percent: 100 },
          steps: [],
        },
      });
    }

    res.json({ success: true, data: status });
  })
);
// ═══════════════════════════════════════════════════════════════════════════
// POST /api/v1/provisioning/:companyId/retry
// ═══════════════════════════════════════════════════════════════════════════

/**
 * يعيد تشغيل مهمة تهيئة فاشلة.
 * - متاح فقط إذا status = 'failed' (retryJob تتحقق داخلياً).
 * - متاح للمستخدم المالك للشركة فقط.
 * - متاح أثناء provisioning (مضاف إلى PROVISIONING_ALLOWED_ROUTES).
 */
router.post(
  '/:companyId/retry',
  authenticate,
  asyncHandler(async (req, res) => {
    const companyId = req.params.companyId;

    // 1) المستخدم يعيد محاولة شركته فقط
    if (req.user.company_id !== companyId) {
      throw new ApiError(403, 'You can only retry your own company provisioning');
    }

    // 2) نفّذ إعادة المحاولة (retryJob تتحقق من الحالة داخلياً)
    try {
      const result = await companyProvisioningService.retryJob(companyId, req.user.id);
      res.json({
        success: true,
        data: result,
        message: 'Provisioning retry scheduled',
      });
    } catch (err) {
      if (err instanceof ApiError) throw err;
      throw new ApiError(500, err.message || 'Failed to retry provisioning');
    }
  })
);

module.exports = router;