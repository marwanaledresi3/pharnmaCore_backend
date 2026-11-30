// routes/workCenterRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/WorkCenterController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { VALID_WC_TYPES } = require('../models/WorkCenter');

router.use(authenticate, requireCompany, requireModule('manufacturing'));

router.get(
  '/',
  authorize('manufacturing.view'),
  [
    query('work_center_type').optional().isIn(VALID_WC_TYPES),
    query('is_active').optional().isIn(['true', 'false']),
    query('branch_id').optional().isUUID(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get('/:id', authorize('manufacturing.view'), [param('id').isUUID()], validate, ctrl.getOne);

router.post(
  '/',
  authorize('manufacturing.work_centers.manage'),
  [
    body('code').isString().trim().notEmpty().isLength({ max: 30 }),
    body('name').isString().trim().notEmpty().isLength({ max: 150 }),
    body('name_en').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('work_center_type').optional().isIn(VALID_WC_TYPES),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('hourly_labor_rate').optional().isFloat({ min: 0 }),
    body('hourly_overhead_rate').optional().isFloat({ min: 0 }),
    body('capacity_per_hour').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('wip_account_id').optional({ nullable: true }).isUUID(),
    body('overhead_account_id').optional({ nullable: true }).isUUID(),
    body('is_active').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 1000 }),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('manufacturing.work_centers.manage'),
  [
    param('id').isUUID(),
    body('code').optional().isString().trim().notEmpty().isLength({ max: 30 }),
    body('name').optional().isString().trim().notEmpty().isLength({ max: 150 }),
    body('name_en').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('work_center_type').optional().isIn(VALID_WC_TYPES),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('hourly_labor_rate').optional().isFloat({ min: 0 }),
    body('hourly_overhead_rate').optional().isFloat({ min: 0 }),
    body('capacity_per_hour').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('wip_account_id').optional({ nullable: true }).isUUID(),
    body('overhead_account_id').optional({ nullable: true }).isUUID(),
    body('is_active').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 1000 }),
  ],
  validate,
  ctrl.update
);

router.delete('/:id', authorize('manufacturing.work_centers.manage'), [param('id').isUUID()], validate, ctrl.remove);

module.exports = router;