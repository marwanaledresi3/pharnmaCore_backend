// routes/qualityInspectionRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/QualityInspectionController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany, requireModule('manufacturing'));

const REF_TYPES = ['production_output', 'production_order', 'goods_receipt', 'product_batch'];
const RESULTS = ['pending', 'passed', 'partial', 'failed'];

router.get(
  '/',
  authorize('manufacturing.view'),
  [
    query('reference_type').optional().isIn(REF_TYPES),
    query('reference_id').optional().isUUID(),
    query('product_id').optional().isUUID(),
    query('result').optional().isIn(RESULTS),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get('/:id', authorize('manufacturing.view'), [param('id').isUUID()], validate, ctrl.getOne);

router.post(
  '/',
  authorize('manufacturing.qc.manage'),
  [
    body('reference_type').isIn(REF_TYPES),
    body('reference_id').isUUID(),
    body('product_id').isUUID(),
    body('inspected_quantity').isFloat({ gt: 0 }),
    body('passed_quantity').optional().isFloat({ min: 0 }),
    body('failed_quantity').optional().isFloat({ min: 0 }),
    body('result').optional().isIn(RESULTS),
    body('batch_id').optional({ nullable: true }).isUUID(),
    body('inspector_employee_id').optional({ nullable: true }).isUUID(),
    body('inspection_date').optional().isISO8601(),
    body('checklist_results').optional().isArray(),
    body('corrective_action').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('manufacturing.qc.manage'),
  [
    param('id').isUUID(),
    body('inspected_quantity').optional().isFloat({ gt: 0 }),
    body('passed_quantity').optional().isFloat({ min: 0 }),
    body('failed_quantity').optional().isFloat({ min: 0 }),
    body('result').optional().isIn(RESULTS),
    body('inspector_employee_id').optional({ nullable: true }).isUUID(),
    body('checklist_results').optional().isArray(),
    body('corrective_action').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.update
);

module.exports = router;