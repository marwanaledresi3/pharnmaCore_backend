// routes/costCenterRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/CostCenterController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { VALID_CENTER_TYPES } = require('../models/CostCenter');

router.use(authenticate, requireCompany);

router.get(
  '/',
  authorize('cost_centers.view'),
  [
    query('center_type').optional().isIn(VALID_CENTER_TYPES),
    query('is_active').optional().isIn(['true', 'false']),
    query('is_postable').optional().isIn(['true', 'false']),
    query('branch_id').optional().isUUID(),
    query('department_id').optional().isUUID(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('tree').optional().isIn(['true', 'false']),
  ],
  validate,
  ctrl.list
);

router.get(
  '/report/summary',
  authorize('cost_centers.view'),
  [
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
  ],
  validate,
  ctrl.summaryReport
);

router.get('/:id', authorize('cost_centers.view'), [param('id').isUUID()], validate, ctrl.getOne);

router.post(
  '/',
  authorize('cost_centers.manage'),
  [
    body('code').isString().trim().notEmpty().isLength({ max: 30 }),
    body('name').isString().trim().notEmpty().isLength({ max: 150 }),
    body('name_en').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('parent_id').optional({ nullable: true }).isUUID(),
    body('center_type').optional().isIn(VALID_CENTER_TYPES),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('department_id').optional({ nullable: true }).isUUID(),
    body('manager_employee_id').optional({ nullable: true }).isUUID(),
    body('is_postable').optional().isBoolean(),
    body('is_active').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 1000 }),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('cost_centers.manage'),
  [
    param('id').isUUID(),
    body('code').optional().isString().trim().notEmpty().isLength({ max: 30 }),
    body('name').optional().isString().trim().notEmpty().isLength({ max: 150 }),
    body('name_en').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('parent_id').optional({ nullable: true }).isUUID(),
    body('center_type').optional().isIn(VALID_CENTER_TYPES),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('department_id').optional({ nullable: true }).isUUID(),
    body('manager_employee_id').optional({ nullable: true }).isUUID(),
    body('is_postable').optional().isBoolean(),
    body('is_active').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 1000 }),
  ],
  validate,
  ctrl.update
);

router.delete('/:id', authorize('cost_centers.manage'), [param('id').isUUID()], validate, ctrl.remove);

module.exports = router;