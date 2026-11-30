// routes/productionOrderRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/ProductionOrderController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { VALID_PRIORITIES, VALID_STATUSES } = require('../models/ProductionOrder');

router.use(authenticate, requireCompany, requireModule('manufacturing'));

router.get(
  '/summary',
  authorize('manufacturing.view'),
  [query('date_from').optional().isISO8601(), query('date_to').optional().isISO8601()],
  validate,
  ctrl.summary
);

router.get(
  '/',
  authorize('manufacturing.view'),
  [
    query('status').optional().isIn(VALID_STATUSES),
    query('product_id').optional().isUUID(),
    query('priority').optional().isIn(VALID_PRIORITIES),
    query('work_center_id').optional().isUUID(),
    query('cost_center_id').optional().isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get(
  '/:id',
  authorize('manufacturing.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.post(
  '/',
  authorize('manufacturing.orders.manage'),
  [
    body('product_id').isUUID(),
    body('source_warehouse_id').isUUID(),
    body('target_warehouse_id').isUUID(),
    body('planned_quantity').isFloat({ gt: 0 }),
    body('order_date').optional({ nullable: true }).isISO8601(),
    body('bom_id').optional({ nullable: true }).isUUID(),
    body('work_center_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('wip_warehouse_id').optional({ nullable: true }).isUUID(),
    body('unit_id').optional({ nullable: true }).isUUID(),
    body('conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('planned_start_date').optional({ nullable: true }).isISO8601(),
    body('planned_end_date').optional({ nullable: true }).isISO8601(),
    body('priority').optional().isIn(VALID_PRIORITIES),
    body('wip_account_id').optional({ nullable: true }).isUUID(),
    body('sales_order_id').optional({ nullable: true }).isUUID(),
    body('use_default_bom').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString(),
    body('materials').optional().isArray(),
    body('materials.*.product_id').if(body('materials').exists()).isUUID(),
    body('materials.*.required_quantity').if(body('materials').exists()).isFloat({ gt: 0 }),
    body('materials.*.warehouse_id').optional({ nullable: true }).isUUID(),
    body('materials.*.unit_id').optional({ nullable: true }).isUUID(),
    body('materials.*.conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('materials.*.unit_cost').optional({ nullable: true }).isFloat({ min: 0 }),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('manufacturing.orders.manage'),
  [
    param('id').isUUID(),
    body('order_date').optional({ nullable: true }).isISO8601(),
    body('planned_quantity').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('priority').optional().isIn(VALID_PRIORITIES),
    body('bom_id').optional({ nullable: true }).isUUID(),
    body('work_center_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('source_warehouse_id').optional({ nullable: true }).isUUID(),
    body('wip_warehouse_id').optional({ nullable: true }).isUUID(),
    body('target_warehouse_id').optional({ nullable: true }).isUUID(),
    body('unit_id').optional({ nullable: true }).isUUID(),
    body('planned_start_date').optional({ nullable: true }).isISO8601(),
    body('planned_end_date').optional({ nullable: true }).isISO8601(),
    body('wip_account_id').optional({ nullable: true }).isUUID(),
    body('sales_order_id').optional({ nullable: true }).isUUID(),
    body('notes').optional({ nullable: true }).isString(),
    body('repopulate_from_bom').optional().isBoolean(),
    body('materials').optional().isArray(),
    body('materials.*.product_id').if(body('materials').exists()).isUUID(),
    body('materials.*.required_quantity').if(body('materials').exists()).isFloat({ gt: 0 }),
    body('materials.*.warehouse_id').optional({ nullable: true }).isUUID(),
    body('materials.*.unit_id').optional({ nullable: true }).isUUID(),
    body('materials.*.conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('materials.*.unit_cost').optional({ nullable: true }).isFloat({ min: 0 }),
  ],
  validate,
  ctrl.update
);

router.post(
  '/:id/populate-materials',
  authorize('manufacturing.orders.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.populateMaterials
);

router.post(
  '/:id/submit',
  authorize('manufacturing.orders.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.submit
);

router.post(
  '/:id/approve',
  authorize('manufacturing.orders.approve'),
  [param('id').isUUID()],
  validate,
  ctrl.approve
);

router.post(
  '/:id/release',
  authorize('manufacturing.orders.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.release
);

router.post(
  '/:id/close',
  authorize('manufacturing.orders.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.close
);

router.post(
  '/:id/cancel',
  authorize('manufacturing.orders.manage'),
  [param('id').isUUID(), body('reason').optional({ nullable: true }).isString().trim()],
  validate,
  ctrl.cancel
);

// صرف وإرجاع المواد الخام
router.post(
  '/:id/consumptions',
  authorize('manufacturing.consume_issue'),
  [
    param('id').isUUID(),
    body('consumption_type').optional().isIn(['issue', 'return']),
    body('consumption_date').optional({ nullable: true }).isISO8601(),
    body('warehouse_id').optional({ nullable: true }).isUUID(),
    body('auto_post').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString(),
    body('items').isArray({ min: 1 }),
    body('items.*.product_id').isUUID(),
    body('items.*.quantity').isFloat({ gt: 0 }),
    body('items.*.batch_id').optional({ nullable: true }).isUUID(),
    body('items.*.order_material_id').optional({ nullable: true }).isUUID(),
    body('items.*.unit_id').optional({ nullable: true }).isUUID(),
    body('items.*.conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('items.*.unit_cost').optional({ nullable: true }).isFloat({ min: 0 }),
  ],
  validate,
  ctrl.createConsumption
);

router.post(
  '/consumptions/:consumptionId/post',
  authorize('manufacturing.consume_issue'),
  [param('consumptionId').isUUID()],
  validate,
  ctrl.postConsumption
);

router.post(
  '/consumptions/:consumptionId/cancel',
  authorize('manufacturing.consume_issue'),
  [param('consumptionId').isUUID()],
  validate,
  ctrl.cancelConsumption
);

// العمالة المباشرة والمصاريف الصناعية
router.post(
  '/:id/labor-overhead',
  authorize('manufacturing.orders.manage'),
  [
    param('id').isUUID(),
    body('cost_category').isIn(['direct_labor', 'overhead', 'subcontract_service']),
    body('log_date').optional({ nullable: true }).isISO8601(),
    body('work_center_id').optional({ nullable: true }).isUUID(),
    body('employee_id').optional({ nullable: true }).isUUID(),
    body('hours_worked').optional({ nullable: true }).isFloat({ min: 0 }),
    body('hourly_rate').optional({ nullable: true }).isFloat({ min: 0 }),
    body('amount').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('offset_account_id').optional({ nullable: true }).isUUID(),
    body('notes').optional({ nullable: true }).isString(),
    body('auto_post').optional().isBoolean(),
  ],
  validate,
  ctrl.createLaborOverheadLog
);

router.post(
  '/labor-overhead/:logId/post',
  authorize('manufacturing.orders.manage'),
  [param('logId').isUUID()],
  validate,
  ctrl.postLaborOverheadLog
);

router.post(
  '/labor-overhead/:logId/cancel',
  authorize('manufacturing.orders.manage'),
  [param('logId').isUUID()],
  validate,
  ctrl.cancelLaborOverheadLog
);

// توريد المنتج التام والهالك
router.post(
  '/:id/outputs',
  authorize('manufacturing.receive_output'),
  [
    param('id').isUUID(),
    body('output_type').optional().isIn(['finished_good', 'by_product', 'scrap']),
    body('output_date').optional({ nullable: true }).isISO8601(),
    body('product_id').optional({ nullable: true }).isUUID(),
    body('warehouse_id').optional({ nullable: true }).isUUID(),
    body('quantity').isFloat({ gt: 0 }),
    body('unit_id').optional({ nullable: true }).isUUID(),
    body('conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('batch_number').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
    body('expiry_date').optional({ nullable: true }).isISO8601(),
    body('unit_cost').optional({ nullable: true }).isFloat({ min: 0 }),
    body('requires_qc').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString(),
    body('auto_post').optional().isBoolean(),
  ],
  validate,
  ctrl.createOutput
);

router.post(
  '/outputs/:outputId/post',
  authorize('manufacturing.receive_output'),
  [param('outputId').isUUID()],
  validate,
  ctrl.postOutput
);

router.post(
  '/outputs/:outputId/cancel',
  authorize('manufacturing.receive_output'),
  [param('outputId').isUUID()],
  validate,
  ctrl.cancelOutput
);

module.exports = router;