// routes/productionOutputRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/ProductionOutputController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const ProductionOutput = require('../models/ProductionOutput');

router.use(authenticate, requireCompany, requireModule('manufacturing'));

router.get(
  '/',
  authorize('manufacturing.view'),
  [
    query('production_order_id').optional().isUUID(),
    query('product_id').optional().isUUID(),
    query('warehouse_id').optional().isUUID(),
    query('output_type').optional().isIn(ProductionOutput.VALID_OUTPUT_TYPES),
    query('qc_status').optional().isIn(ProductionOutput.VALID_QC_STATUSES),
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
  authorize('manufacturing.receive_output'),
  [
    body('output_number').optional().isString().trim().notEmpty().isLength({ max: 50 }),
    body('production_order_id').isUUID(),
    body('output_type').optional().isIn(ProductionOutput.VALID_OUTPUT_TYPES),
    body('output_date').optional({ nullable: true }).isISO8601(),
    body('product_id').isUUID(),
    body('warehouse_id').isUUID(),
    body('batch_id').optional({ nullable: true }).isUUID(),
    body('batch_number').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
    body('expiry_date').optional({ nullable: true }).isISO8601(),
    body('unit_id').optional({ nullable: true }).isUUID(),
    body('conversion_factor').optional().isFloat({ gt: 0 }),
    body('quantity').isFloat({ gt: 0 }),
    body('unit_cost').optional().isFloat({ min: 0 }),
    body('qc_status').optional().isIn(ProductionOutput.VALID_QC_STATUSES),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('manufacturing.receive_output'),
  [
    param('id').isUUID(),
    body('output_type').optional().isIn(ProductionOutput.VALID_OUTPUT_TYPES),
    body('output_date').optional({ nullable: true }).isISO8601(),
    body('product_id').optional().isUUID(),
    body('warehouse_id').optional().isUUID(),
    body('batch_id').optional({ nullable: true }).isUUID(),
    body('batch_number').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
    body('expiry_date').optional({ nullable: true }).isISO8601(),
    body('unit_id').optional({ nullable: true }).isUUID(),
    body('conversion_factor').optional().isFloat({ gt: 0 }),
    body('quantity').optional().isFloat({ gt: 0 }),
    body('unit_cost').optional().isFloat({ min: 0 }),
    body('qc_status').optional().isIn(ProductionOutput.VALID_QC_STATUSES),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.update
);

router.patch(
  '/:id/qc-status',
  authorize('manufacturing.receive_output'),
  [
    param('id').isUUID(),
    body('qc_status').optional().isIn(ProductionOutput.VALID_QC_STATUSES),
    body('status').optional().isIn(ProductionOutput.VALID_QC_STATUSES),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.updateQcStatus
);

router.post(
  '/:id/post',
  authorize('manufacturing.receive_output'),
  [param('id').isUUID(), body('require_passed_qc').optional().isBoolean()],
  validate,
  ctrl.post
);

router.post(
  '/:id/cancel',
  authorize('manufacturing.receive_output'),
  [param('id').isUUID(), body('notes').optional({ nullable: true }).isString()],
  validate,
  ctrl.cancel
);

router.delete(
  '/:id',
  authorize('manufacturing.receive_output'),
  [param('id').isUUID()],
  validate,
  ctrl.removeDraft
);

module.exports = router;