// routes/workOrderRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/WorkOrderController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const {
  VALID_WO_TYPES,
  VALID_WO_PRIORITIES,
  VALID_WO_BILLING_MODES,
  VALID_WO_STATUSES,
} = require('../models/WorkOrder');

router.use(authenticate, requireCompany, requireModule('services'));

// ═══════════════════════════════════════════════════════════════
// قراءة
// ═══════════════════════════════════════════════════════════════
router.get(
  '/',
  authorize('services.view'),
  [
    query('status').optional().isIn(VALID_WO_STATUSES),
    query('work_order_type').optional().isIn(VALID_WO_TYPES),
    query('priority').optional().isIn(VALID_WO_PRIORITIES),
    query('billing_mode').optional().isIn(VALID_WO_BILLING_MODES),
    query('customer_id').optional().isUUID(),
    query('service_contract_id').optional().isUUID(),
    query('branch_id').optional().isUUID(),
    query('cost_center_id').optional().isUUID(),
    query('assigned_employee_id').optional().isUUID(),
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
// ⚠️ المسارات الثابتة (sub-resources) قبل /:id
// ═══════════════════════════════════════════════════════════════

// قرار سجل الساعات (approve/reject)
router.patch(
  '/timesheets/:timesheetId/decision',
  authorize('services.timesheets.approve'),
  [
    param('timesheetId').isUUID(),
    body('decision').optional().isIn(['approved', 'rejected']),
    body('status').optional().isIn(['approved', 'rejected']),
    body().custom((v) => {
      if (!v.decision && !v.status) {
        throw new Error('يجب تمرير decision أو status');
      }
      return true;
    }),
  ],
  validate,
  ctrl.decideTimesheet
);

// إصدار مادة (issue material)
router.post(
  '/materials/:materialId/issue',
  authorize('services.materials.issue'),
  [param('materialId').isUUID()],
  validate,
  ctrl.issueMaterial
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

router.post(
  '/',
  authorize('services.work_orders.manage'),
  [
    body('work_order_number').optional().isString().trim().notEmpty().isLength({ max: 50 }),
    body('work_order_date').optional({ nullable: true }).isISO8601(),
    body('title').isString().trim().notEmpty().isLength({ max: 250 }),
    body('description').optional({ nullable: true }).isString(),
    body('work_order_type').optional().isIn(VALID_WO_TYPES),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('service_contract_id').optional({ nullable: true }).isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('assigned_employee_id').optional({ nullable: true }).isUUID(),
    body('currency_id').optional({ nullable: true }).isUUID(),
    body('exchange_rate').optional().isFloat({ gt: 0 }),
    body('priority').optional().isIn(VALID_WO_PRIORITIES),
    body('billing_mode').optional().isIn(VALID_WO_BILLING_MODES),
    body('scheduled_start_at').optional({ nullable: true }).isISO8601(),
    body('scheduled_end_at').optional({ nullable: true }).isISO8601(),
    body('estimated_hours').optional().isFloat({ min: 0 }),
    body('other_cost').optional().isFloat({ min: 0 }),
    body('billable_amount').optional().isFloat({ min: 0 }),
    body('tax_rate').optional().isFloat({ min: 0, max: 100 }),
    body('tax_amount').optional().isFloat({ min: 0 }),
    body('status').optional().isIn(VALID_WO_STATUSES),
    body('resolution_notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('services.work_orders.manage'),
  [
    param('id').isUUID(),
    body('title').optional().isString().trim().notEmpty().isLength({ max: 250 }),
    body('description').optional({ nullable: true }).isString(),
    body('work_order_type').optional().isIn(VALID_WO_TYPES),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('service_contract_id').optional({ nullable: true }).isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('assigned_employee_id').optional({ nullable: true }).isUUID(),
    body('priority').optional().isIn(VALID_WO_PRIORITIES),
    body('billing_mode').optional().isIn(VALID_WO_BILLING_MODES),
    body('scheduled_start_at').optional({ nullable: true }).isISO8601(),
    body('scheduled_end_at').optional({ nullable: true }).isISO8601(),
    body('estimated_hours').optional().isFloat({ min: 0 }),
    body('other_cost').optional().isFloat({ min: 0 }),
    body('billable_amount').optional().isFloat({ min: 0 }),
    body('tax_rate').optional().isFloat({ min: 0, max: 100 }),
    body('resolution_notes').optional({ nullable: true }).isString(),
    body('customer_rating').optional({ nullable: true }).isInt({ min: 1, max: 5 }),
  ],
  validate,
  ctrl.update
);

// ═══════════════════════════════════════════════════════════════
// سير العمل (Workflow)
// ═══════════════════════════════════════════════════════════════
router.post(
  '/:id/submit',
  authorize('services.work_orders.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.submit
);

router.patch(
  '/:id/status',
  authorize('services.work_orders.manage'),
  [
    param('id').isUUID(),
    body('status').isIn(VALID_WO_STATUSES),
    body('resolution_notes').optional({ nullable: true }).isString(),
    body('customer_rating').optional({ nullable: true }).isInt({ min: 1, max: 5 }),
  ],
  validate,
  ctrl.transitionStatus
);

// alias للتوافق مع الاستدعاءات القديمة (POST)
router.post(
  '/:id/status',
  authorize('services.work_orders.manage'),
  [
    param('id').isUUID(),
    body('status').isIn(VALID_WO_STATUSES),
    body('resolution_notes').optional({ nullable: true }).isString(),
    body('customer_rating').optional({ nullable: true }).isInt({ min: 1, max: 5 }),
  ],
  validate,
  ctrl.transitionStatus
);

router.post(
  '/:id/start',
  authorize('services.work_orders.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.start
);

router.post(
  '/:id/complete',
  authorize('services.work_orders.manage'),
  [
    param('id').isUUID(),
    body('resolution_notes').optional({ nullable: true }).isString(),
    body('customer_rating').optional({ nullable: true }).isInt({ min: 1, max: 5 }),
  ],
  validate,
  ctrl.complete
);

// ═══════════════════════════════════════════════════════════════
// الفوترة
// ═══════════════════════════════════════════════════════════════
router.post(
  '/:id/invoice',
  authorize('services.work_orders.invoice'),
  [param('id').isUUID()],
  validate,
  ctrl.invoiceWorkOrder
);

// ═══════════════════════════════════════════════════════════════
// Timesheets
// ═══════════════════════════════════════════════════════════════
router.post(
  '/:id/timesheets',
  authorize('services.work_orders.manage'),
  [
    param('id').isUUID(),
    body('employee_id').isUUID(),
    body('work_date').optional({ nullable: true }).isISO8601(),
    body('start_time').optional({ nullable: true }).isString().trim(),
    body('end_time').optional({ nullable: true }).isString().trim(),
    body('hours_worked').isFloat({ gt: 0 }),
    body('hourly_cost_rate').optional().isFloat({ min: 0 }),
    body('hourly_bill_rate').optional().isFloat({ min: 0 }),
    body('is_billable').optional().isBoolean(),
    body('description').optional({ nullable: true }).isString(),
    body('auto_approve').optional().isBoolean(),
  ],
  validate,
  ctrl.addTimesheet
);

// ═══════════════════════════════════════════════════════════════
// المواد / قطع الغيار
// ═══════════════════════════════════════════════════════════════
router.post(
  '/:id/materials',
  authorize('services.materials.issue'),
  [
    param('id').isUUID(),
    body('product_id').isUUID(),
    body('warehouse_id').isUUID(),
    body('batch_id').optional({ nullable: true }).isUUID(),
    body('unit_id').optional({ nullable: true }).isUUID(),
    body('conversion_factor').optional().isFloat({ gt: 0 }),
    body('quantity').isFloat({ gt: 0 }),
    body('unit_bill_price').optional().isFloat({ min: 0 }),
    body('is_billable').optional().isBoolean(),
    body('auto_issue').optional().isBoolean(),
    body('save_as_draft').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.addMaterial
);

module.exports = router;