// routes/serviceContractRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/ServiceContractController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const {
  VALID_CONTRACT_TYPES,
  VALID_BILLING_CYCLES,
  VALID_CONTRACT_STATUSES,
} = require('../models/ServiceContract');

router.use(authenticate, requireCompany, requireModule('services'));

// ═══════════════════════════════════════════════════════════════
// قواعد مشتركة
// ═══════════════════════════════════════════════════════════════
const contractItemsRules = [
  body('items').optional().isArray(),
  body('items.*.product_id').optional({ nullable: true }).isUUID(),
  body('items.*.description').if(body('items').exists()).isString().trim().notEmpty(),
  body('items.*.unit_id').optional({ nullable: true }).isUUID(),
  body('items.*.quantity').optional().isFloat({ gt: 0 }),
  body('items.*.unit_price').optional().isFloat({ min: 0 }),
  body('items.*.tax_rate').optional().isFloat({ min: 0, max: 100 }),
  body('items.*.sort_order').optional().isInt({ min: 0 }),
];

// ═══════════════════════════════════════════════════════════════
// ⚠️ المسارات الثابتة (sub-resources) — قبل /:id
// ═══════════════════════════════════════════════════════════════

// تقرير الربحية (بدون contract_id في المسار)
router.get(
  '/profitability',
  authorize('services.view'),
  [
    query('contract_id').optional().isUUID(),
    query('customer_id').optional().isUUID(),
    query('status').optional().isIn(VALID_CONTRACT_STATUSES),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
  ],
  validate,
  ctrl.profitability
);

// الفواتير المستحقة
router.get(
  '/due-billings',
  authorize('services.contracts.bill'),
  [
    query('contract_id').optional().isUUID(),
    query('customer_id').optional().isUUID(),
    query('status').optional().isIn(['scheduled', 'invoiced', 'skipped', 'cancelled']),
    query('due_before').optional().isISO8601(),
    query('billing_date_from').optional().isISO8601(),
    query('billing_date_to').optional().isISO8601(),
  ],
  validate,
  ctrl.dueBillings
);

// ⚠️ مسارات الجدولة الثابتة — يجب أن تأتي قبل /:id
router.post(
  '/schedules/:scheduleId/post',
  authorize('services.contracts.bill'),
  [param('scheduleId').isUUID()],
  validate,
  ctrl.postScheduleBilling
);

// alias أوضح
router.post(
  '/schedules/:scheduleId/bill',
  authorize('services.contracts.bill'),
  [param('scheduleId').isUUID()],
  validate,
  ctrl.postScheduleBilling
);

router.post(
  '/schedules/:scheduleId/skip',
  authorize('services.contracts.bill'),
  [param('scheduleId').isUUID()],
  validate,
  ctrl.skipSchedule
);

// ═══════════════════════════════════════════════════════════════
// قائمة العقود
// ═══════════════════════════════════════════════════════════════
router.get(
  '/',
  authorize('services.view'),
  [
    query('status').optional().isIn(VALID_CONTRACT_STATUSES),
    query('contract_type').optional().isIn(VALID_CONTRACT_TYPES),
    query('billing_cycle').optional().isIn(VALID_BILLING_CYCLES),
    query('customer_id').optional().isUUID(),
    query('branch_id').optional().isUUID(),
    query('cost_center_id').optional().isUUID(),
    query('account_manager_id').optional().isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

// ═══════════════════════════════════════════════════════════════
// المسارات العامة (/:id) — بعد الثابتة
// ═══════════════════════════════════════════════════════════════
router.get(
  '/:id',
  authorize('services.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

// ربحية عقد محدد
router.get(
  '/:id/profitability',
  authorize('services.view'),
  [param('id').isUUID()],
  validate,
  ctrl.profitability
);

// ═══════════════════════════════════════════════════════════════
// إنشاء / تحديث
// ═══════════════════════════════════════════════════════════════
router.post(
  '/',
  authorize('services.contracts.manage'),
  [
    body('contract_number').optional().isString().trim().notEmpty().isLength({ max: 50 }),
    body('title').isString().trim().notEmpty().isLength({ max: 250 }),
    body('contract_type').optional().isIn(VALID_CONTRACT_TYPES),
    body('customer_id').isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('account_manager_id').optional({ nullable: true }).isUUID(),
    body('currency_id').optional({ nullable: true }).isUUID(),
    body('exchange_rate').optional().isFloat({ gt: 0 }),
    body('start_date').isISO8601(),
    body('end_date').isISO8601(),
    body('auto_renew').optional().isBoolean(),
    body('renewal_notice_days').optional().isInt({ min: 0 }),
    body('billing_cycle').optional().isIn(VALID_BILLING_CYCLES),
    body('contract_value').optional().isFloat({ min: 0 }),
    body('periodic_amount').optional().isFloat({ min: 0 }),
    body('tax_rate').optional().isFloat({ min: 0, max: 100 }),
    body('included_hours').optional().isFloat({ min: 0 }),
    body('overage_hourly_rate').optional().isFloat({ min: 0 }),
    body('sla_response_hours').optional({ nullable: true }).isInt({ min: 0 }),
    body('sla_resolution_hours').optional({ nullable: true }).isInt({ min: 0 }),
    body('terms_and_conditions').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
    body('activate_immediately').optional().isBoolean(),
    body('generate_schedule').optional().isBoolean(),
    body('auto_generate_schedule').optional().isBoolean(),
    ...contractItemsRules,
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('services.contracts.manage'),
  [
    param('id').isUUID(),
    body('title').optional().isString().trim().notEmpty().isLength({ max: 250 }),
    body('contract_type').optional().isIn(VALID_CONTRACT_TYPES),
    body('customer_id').optional().isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('account_manager_id').optional({ nullable: true }).isUUID(),
    body('currency_id').optional().isUUID(),
    body('exchange_rate').optional().isFloat({ gt: 0 }),
    body('start_date').optional().isISO8601(),
    body('end_date').optional().isISO8601(),
    body('auto_renew').optional().isBoolean(),
    body('renewal_notice_days').optional().isInt({ min: 0 }),
    body('billing_cycle').optional().isIn(VALID_BILLING_CYCLES),
    body('contract_value').optional().isFloat({ min: 0 }),
    body('periodic_amount').optional().isFloat({ min: 0 }),
    body('tax_rate').optional().isFloat({ min: 0, max: 100 }),
    body('included_hours').optional().isFloat({ min: 0 }),
    body('overage_hourly_rate').optional().isFloat({ min: 0 }),
    body('sla_response_hours').optional({ nullable: true }).isInt({ min: 0 }),
    body('sla_resolution_hours').optional({ nullable: true }).isInt({ min: 0 }),
    body('status').optional().isIn(VALID_CONTRACT_STATUSES),
    body('terms_and_conditions').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
    ...contractItemsRules,
  ],
  validate,
  ctrl.update
);

// ═══════════════════════════════════════════════════════════════
// سير العمل
// ═══════════════════════════════════════════════════════════════
router.post(
  '/:id/submit',
  authorize('services.contracts.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.submit
);

router.post(
  '/:id/activate',
  authorize('services.contracts.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.activate
);

// PATCH (RESTful) + POST (alias للتوافق)
router.patch(
  '/:id/status',
  authorize('services.contracts.manage'),
  [
    param('id').isUUID(),
    body('status').isIn(VALID_CONTRACT_STATUSES),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.changeStatus
);

router.post(
  '/:id/status',
  authorize('services.contracts.manage'),
  [
    param('id').isUUID(),
    body('status').isIn(VALID_CONTRACT_STATUSES),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.changeStatus
);

// ═══════════════════════════════════════════════════════════════
// جدولة الفوترة (على مستوى العقد)
// ═══════════════════════════════════════════════════════════════
router.post(
  '/:id/generate-schedule',
  authorize('services.contracts.bill'),
  [param('id').isUUID()],
  validate,
  ctrl.generateSchedule
);

module.exports = router;