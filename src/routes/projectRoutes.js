// routes/projectRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/ProjectController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const {
  VALID_PROJECT_TYPES,
  VALID_PROJECT_STATUSES,
  VALID_PHASE_STATUSES,
} = require('../models/Project');

router.use(authenticate, requireCompany, requireModule('projects_contracting'));

router.get(
  '/financial-summary',
  authorize('projects.view'),
  [query('status').optional().isIn(VALID_PROJECT_STATUSES)],
  validate,
  ctrl.getFinancialSummary
);

router.get(
  '/',
  authorize('projects.view'),
  [
    query('status').optional().isIn(VALID_PROJECT_STATUSES),
    query('project_type').optional().isIn(VALID_PROJECT_TYPES),
    query('customer_id').optional().isUUID(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get('/:id', authorize('projects.view'), [param('id').isUUID()], validate, ctrl.getOne);
router.get(
  '/:id/boq',
  authorize('projects.view'),
  [param('id').isUUID()],
  validate,
  ctrl.listBoq
);
router.post(
  '/',
  authorize('projects.manage'),
  [
    body('name').isString().trim().notEmpty().isLength({ max: 250 }),
    body('name_en').optional({ values: 'falsy' }).isString().trim().isLength({ max: 250 }),
    body('project_type').optional({ values: 'falsy' }).isIn(VALID_PROJECT_TYPES),
    body('customer_id').optional({ values: 'falsy' }).isUUID(),
    body('branch_id').optional({ values: 'falsy' }).isUUID(),
    body('cost_center_id').optional({ values: 'falsy' }).isUUID(),
    body('site_warehouse_id').optional({ values: 'falsy' }).isUUID(),
    body('project_manager_id').optional({ values: 'falsy' }).isUUID(),
    body('currency_id').optional({ values: 'falsy' }).isUUID(),
    body('exchange_rate').optional({ values: 'falsy' }).isFloat({ gt: 0 }),
    body('original_contract_value').optional({ values: 'falsy' }).isFloat({ min: 0 }),
    body('estimated_budget_cost').optional({ values: 'falsy' }).isFloat({ min: 0 }),
    body('advance_payment_percent').optional({ values: 'falsy' }).isFloat({ min: 0, max: 100 }),
    body('retention_percent').optional({ values: 'falsy' }).isFloat({ min: 0, max: 100 }),
    body('completion_percent').optional({ values: 'falsy' }).isFloat({ min: 0, max: 100 }),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('projects.manage'),
  [
    param('id').isUUID(),
    body('name').optional().isString().trim().notEmpty().isLength({ max: 250 }),
    body('name_en').optional({ nullable: true }).isString().trim().isLength({ max: 250 }),
    body('project_type').optional().isIn(VALID_PROJECT_TYPES),
    body('status').optional().isIn(VALID_PROJECT_STATUSES),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('site_warehouse_id').optional({ nullable: true }).isUUID(),
    body('project_manager_id').optional({ nullable: true }).isUUID(),
    body('original_contract_value').optional().isFloat({ min: 0 }),
    body('estimated_budget_cost').optional().isFloat({ min: 0 }),
    body('advance_payment_percent').optional().isFloat({ min: 0, max: 100 }),
    body('retention_percent').optional().isFloat({ min: 0, max: 100 }),
    body('completion_percent').optional().isFloat({ min: 0, max: 100 }),
  ],
  validate,
  ctrl.update
);

router.post('/:id/activate', authorize('projects.manage'), [param('id').isUUID()], validate, ctrl.activate);

// Phases (WBS)
router.post(
  '/:id/phases',
  authorize('projects.manage'),
  [
    param('id').isUUID(),
    body('phase_code').isString().trim().notEmpty().isLength({ max: 30 }),
    body('name').isString().trim().notEmpty().isLength({ max: 200 }),
    body('status').optional().isIn(VALID_PHASE_STATUSES),
    body('weight_percent').optional().isFloat({ min: 0, max: 100 }),
    body('completion_percent').optional().isFloat({ min: 0, max: 100 }),
    body('budget_amount').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.addPhase
);

router.patch(
  '/:id/phases/:phaseId',
  authorize('projects.manage'),
  [
    param('id').isUUID(),
    param('phaseId').isUUID(),
    body('name').optional().isString().trim().notEmpty().isLength({ max: 200 }),
    body('status').optional().isIn(VALID_PHASE_STATUSES),
    body('weight_percent').optional().isFloat({ min: 0, max: 100 }),
    body('completion_percent').optional().isFloat({ min: 0, max: 100 }),
    body('budget_amount').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.updatePhase
);

router.delete(
  '/:id/phases/:phaseId',
  authorize('projects.manage'),
  [param('id').isUUID(), param('phaseId').isUUID()],
  validate,
  ctrl.deletePhase
);

// BOQ Items
router.post(
  '/:id/boq',
  authorize('projects.manage'),
  [
    param('id').isUUID(),
    body('item_code').isString().trim().notEmpty().isLength({ max: 50 }),
    body('description').isString().trim().notEmpty(),
    body('contract_quantity').isFloat({ gt: 0 }),
    body('unit_price').optional().isFloat({ min: 0 }),
    body('estimated_unit_cost').optional().isFloat({ min: 0 }),
    body('phase_id').optional({ nullable: true }).isUUID(),
    body('product_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.addBoqItem
);

router.patch(
  '/:id/boq/:itemId',
  authorize('projects.manage'),
  [
    param('id').isUUID(),
    param('itemId').isUUID(),
    body('description').optional().isString().trim().notEmpty(),
    body('contract_quantity').optional().isFloat({ gt: 0 }),
    body('unit_price').optional().isFloat({ min: 0 }),
    body('estimated_unit_cost').optional().isFloat({ min: 0 }),
    body('executed_quantity').optional().isFloat({ min: 0 }),
    body('phase_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.updateBoqItem
);

router.delete(
  '/:id/boq/:itemId',
  authorize('projects.manage'),
  [param('id').isUUID(), param('itemId').isUUID()],
  validate,
  ctrl.deleteBoqItem
);

// Variation Orders
router.post(
  '/:id/variation-orders',
  authorize('projects.variation_orders'),
  [
    param('id').isUUID(),
    body('title').isString().trim().notEmpty().isLength({ max: 250 }),
    body('amount_delta').isFloat(),
    body('days_delta').optional().isInt(),
    body('vo_date').optional().isISO8601(),
  ],
  validate,
  ctrl.createVariationOrder
);

router.post(
  '/variation-orders/:voId/submit',
  authorize('projects.variation_orders'),
  [param('voId').isUUID()],
  validate,
  ctrl.submitVariationOrder
);

router.post(
  '/variation-orders/:voId/approve',
  authorize('projects.variation_orders'),
  [param('voId').isUUID()],
  validate,
  ctrl.approveVariationOrder
);

// Progress Logs
router.post(
  '/:id/progress-logs',
  authorize('projects.manage'),
  [
    param('id').isUUID(),
    body('completion_percent').isFloat({ min: 0, max: 100 }),
    body('work_summary').isString().trim().notEmpty(),
    body('phase_id').optional({ nullable: true }).isUUID(),
    body('log_date').optional().isISO8601(),
  ],
  validate,
  ctrl.addProgressLog
);

module.exports = router;