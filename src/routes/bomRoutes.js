// routes/bomRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/BomController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { VALID_BOM_TYPES, VALID_BOM_STATUSES, VALID_ISSUE_METHODS } = require('../models/Bom');

router.use(authenticate, requireCompany, requireModule('manufacturing'));

router.get(
  '/',
  authorize('manufacturing.view'),
  [
    query('product_id').optional().isUUID(),
    query('status').optional().isIn(VALID_BOM_STATUSES),
    query('bom_type').optional().isIn(VALID_BOM_TYPES),
    query('default_work_center_id').optional().isUUID(),
    query('is_active').optional().isIn(['true', 'false']),
    query('is_default').optional().isIn(['true', 'false']),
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

const itemRules = [
  body('items').isArray({ min: 1 }),
  body('items.*.component_product_id').isUUID(),
  body('items.*.quantity').isFloat({ gt: 0 }),
  body('items.*.unit_id').optional({ nullable: true }).isUUID(),
  body('items.*.unit').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
  body('items.*.conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
  body('items.*.scrap_percent').optional({ nullable: true }).isFloat({ min: 0, lt: 100 }),
  body('items.*.is_optional').optional().isBoolean(),
  body('items.*.issue_method').optional().isIn(VALID_ISSUE_METHODS),
  body('items.*.sort_order').optional().isInt({ min: 0 }),
  body('items.*.notes').optional({ nullable: true }).isString(),
];

const opRules = [
  body('operations').optional().isArray(),
  body('operations.*.operation_name').isString().trim().notEmpty().isLength({ max: 150 }),
  body('operations.*.operation_seq').optional().isInt({ min: 1 }),
  body('operations.*.work_center_id').optional({ nullable: true }).isUUID(),
  body('operations.*.setup_minutes').optional({ nullable: true }).isFloat({ min: 0 }),
  body('operations.*.run_minutes_per_unit').optional({ nullable: true }).isFloat({ min: 0 }),
  body('operations.*.labor_cost_per_hour').optional({ nullable: true }).isFloat({ min: 0 }),
  body('operations.*.overhead_cost_per_hour').optional({ nullable: true }).isFloat({ min: 0 }),
  body('operations.*.notes').optional({ nullable: true }).isString(),
];

router.post(
  '/',
  authorize('manufacturing.bom.manage'),
  [
    body('product_id').isUUID(),
    body('name').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('code').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('variant_name').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('version').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('output_quantity').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('output_unit_id').optional({ nullable: true }).isUUID(),
    body('unit').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('default_work_center_id').optional({ nullable: true }).isUUID(),
    body('scrap_percent').optional({ nullable: true }).isFloat({ min: 0, lt: 100 }),
    body('bom_type').optional().isIn(VALID_BOM_TYPES),
    body('is_default').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString(),
    ...itemRules,
    ...opRules,
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('manufacturing.bom.manage'),
  [
    param('id').isUUID(),
    body('code').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('name').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('variant_name').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('output_quantity').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('output_unit_id').optional({ nullable: true }).isUUID(),
    body('unit').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('default_work_center_id').optional({ nullable: true }).isUUID(),
    body('scrap_percent').optional({ nullable: true }).isFloat({ min: 0, lt: 100 }),
    body('bom_type').optional().isIn(VALID_BOM_TYPES),
    body('is_default').optional().isBoolean(),
    body('is_active').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString(),
    body('items').optional().isArray({ min: 1 }),
    body('items.*.component_product_id').if(body('items').exists()).isUUID(),
    body('items.*.quantity').if(body('items').exists()).isFloat({ gt: 0 }),
    body('items.*.unit_id').optional({ nullable: true }).isUUID(),
    body('items.*.unit').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('items.*.conversion_factor').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('items.*.scrap_percent').optional({ nullable: true }).isFloat({ min: 0, lt: 100 }),
    body('items.*.is_optional').optional().isBoolean(),
    body('items.*.issue_method').optional().isIn(VALID_ISSUE_METHODS),
    body('items.*.sort_order').optional().isInt({ min: 0 }),
    body('items.*.notes').optional({ nullable: true }).isString(),
    ...opRules,
  ],
  validate,
  ctrl.update
);

router.post(
  '/:id/submit',
  authorize('manufacturing.bom.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.submit
);

router.post(
  '/:id/activate',
  authorize('manufacturing.bom.approve'),
  [param('id').isUUID()],
  validate,
  ctrl.activate
);

router.post(
  '/:id/archive',
  authorize('manufacturing.bom.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.archive
);

router.post(
  '/:id/set-default',
  authorize('manufacturing.bom.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.setDefault
);

router.delete(
  '/:id',
  authorize('manufacturing.bom.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.remove
);

module.exports = router;