// routes/fiscalYearRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/FiscalYearController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { VALID_FISCAL_YEAR_STATUSES, VALID_PERIOD_STATUSES } = require('../models/FiscalYear');

router.use(authenticate, requireCompany, requireModule('accounting'));

// ═══════════════════════════════════════════════════════════════
// قواعد مشتركة
// ═══════════════════════════════════════════════════════════════
const periodItemRules = [
  body('periods.*.period_no').isInt({ min: 1 }),
  body('periods.*.name').isString().trim().notEmpty().isLength({ max: 100 }),
  body('periods.*.start_date').isISO8601(),
  body('periods.*.end_date').isISO8601(),
  body('periods.*.status').optional().isIn(VALID_PERIOD_STATUSES),
];

// ═══════════════════════════════════════════════════════════════
// قراءة
// ═══════════════════════════════════════════════════════════════
router.get(
  '/',
  authorize('fiscal_periods.view'),
  [
    query('status').optional().isIn(VALID_FISCAL_YEAR_STATUSES),
    query('code').optional().isString().trim().isLength({ max: 20 }),
    query('date').optional().isISO8601(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
  ],
  validate,
  ctrl.list
);

// ═══════════════════════════════════════════════════════════════
// الفترات — يجب أن تأتي قبل /:id
// ═══════════════════════════════════════════════════════════════

// قفل/فتح فترة (open ↔ locked)
router.patch(
  '/periods/:periodId/status',
  authorize('fiscal_periods.manage'),
  [
    param('periodId').isUUID(),
    body('status').isIn(['open', 'locked']),
  ],
  validate,
  ctrl.setPeriodStatus
);

// إغلاق فترة — المسار الوحيد للإغلاق (ينشئ القيود)
router.post(
  '/periods/:periodId/close',
  authorize('fiscal_periods.manage'),
  [param('periodId').isUUID()],
  validate,
  ctrl.closePeriod
);

// ═══════════════════════════════════════════════════════════════
// مسارات السنة المالية
// ═══════════════════════════════════════════════════════════════
router.get(
  '/:id',
  authorize('fiscal_periods.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);


router.post(
  '/:id/generate-periods',
  authorize('fiscal_periods.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.generatePeriods
);

router.post(
  '/',
  authorize('fiscal_periods.manage'),
  [
    body('year').optional().isInt({ min: 1900, max: 9999 }),
    body('code')
      .if(body('year').not().exists())
      .isString().trim().notEmpty().isLength({ max: 20 }),
    body('name')
      .if(body('year').not().exists())
      .isString().trim().notEmpty().isLength({ max: 100 }),
    body('start_date')
      .if(body('year').not().exists())
      .isISO8601(),
    body('end_date')
      .if(body('year').not().exists())
      .isISO8601(),
    body('status').optional().isIn(VALID_FISCAL_YEAR_STATUSES),
    body('generate_monthly_periods').optional().isBoolean(),
    body('periods').optional().isArray(),
    ...periodItemRules,
    body().custom((value) => {
      const hasYear = value.year !== undefined && value.year !== null;
      const hasFull = value.code && value.name && value.start_date && value.end_date;
      if (!hasYear && !hasFull) {
        throw new Error('يجب تمرير year فقط، أو code + name + start_date + end_date');
      }
      return true;
    }),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('fiscal_periods.manage'),
  [
    param('id').isUUID(),
    body('code').optional().isString().trim().notEmpty().isLength({ max: 20 }),
    body('name').optional().isString().trim().notEmpty().isLength({ max: 100 }),
    body('start_date').optional().isISO8601(),
    body('end_date').optional().isISO8601(),
  ],
  validate,
  ctrl.update
);

router.post(
  '/:id/periods',
  authorize('fiscal_periods.manage'),
  [
    param('id').isUUID(),
    body('periods').isArray({ min: 1 }),
    ...periodItemRules,
  ],
  validate,
  ctrl.addPeriods
);

// إغلاق السنة مع قيد الإقفال
router.post(
  '/:id/close',
  authorize('fiscal_periods.manage'),
  [
    param('id').isUUID(),
    body('retained_earnings_account_id').optional().isUUID(),
  ],
  validate,
  ctrl.closeYear
);

// إغلاق السنة بدون قيد (حالات خاصة)
router.post(
  '/:id/close-simple',
  authorize('fiscal_periods.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.closeYearSimple
);

router.post(
  '/:id/reopen',
  authorize('fiscal_periods.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.reopenYear
);

router.delete(
  '/:id',
  authorize('fiscal_periods.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.remove
);

module.exports = router;