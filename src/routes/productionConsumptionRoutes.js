// routes/productionConsumptionRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/ProductionConsumptionController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany, requireModule('manufacturing'));

router.get(
  '/',
  authorize('manufacturing.view'),
  [
    query('production_order_id').optional().isUUID(),
    query('warehouse_id').optional().isUUID(),
    query('consumption_type').optional().isIn(['issue', 'return']),
    query('status').optional().isIn(['draft', 'posted', 'cancelled']),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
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
  authorize('manufacturing.consume_issue'),
  [
    body('consumption_number').optional().isString().trim().notEmpty().isLength({ max: 50 }),
    body('production_order_id').isUUID(),
    body('consumption_type').optional().isIn(['issue', 'return']),
    body('consumption_date').optional({ nullable: true }).isISO8601(),
    body('warehouse_id').isUUID(),
    body('notes').optional({ nullable: true }).isString(),
    body('items').isArray({ min: 1 }),
    body('items.*.product_id').isUUID(),
    body('items.*.quantity').isFloat({ gt: 0 }),
    body('items.*.batch_id').optional({ nullable: true }).isUUID(),
    body('items.*.order_material_id').optional({ nullable: true }).isUUID(),
    body('items.*.unit_id').optional({ nullable: true }).isUUID(),
    body('items.*.conversion_factor').optional().isFloat({ gt: 0 }),
    body('items.*.unit_cost').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('manufacturing.consume_issue'),
  [
    param('id').isUUID(),
    body('consumption_type').optional().isIn(['issue', 'return']),
    body('consumption_date').optional({ nullable: true }).isISO8601(),
    body('warehouse_id').optional().isUUID(),
    body('notes').optional({ nullable: true }).isString(),
    body('items').optional().isArray({ min: 1 }),
    body('items.*.product_id').if(body('items').exists()).isUUID(),
    body('items.*.quantity').if(body('items').exists()).isFloat({ gt: 0 }),
    body('items.*.batch_id').optional({ nullable: true }).isUUID(),
    body('items.*.order_material_id').optional({ nullable: true }).isUUID(),
    body('items.*.unit_id').optional({ nullable: true }).isUUID(),
    body('items.*.conversion_factor').optional().isFloat({ gt: 0 }),
    body('items.*.unit_cost').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.update
);

router.post(
  '/:id/post',
  authorize('manufacturing.consume_issue'),
  [param('id').isUUID()],
  validate,
  ctrl.post
);

router.post(
  '/:id/cancel',
  authorize('manufacturing.consume_issue'),
  [param('id').isUUID(), body('notes').optional({ nullable: true }).isString()],
  validate,
  ctrl.cancel
);

router.delete(
  '/:id',
  authorize('manufacturing.consume_issue'),
  [param('id').isUUID()],
  validate,
  ctrl.removeDraft
);

module.exports = router;