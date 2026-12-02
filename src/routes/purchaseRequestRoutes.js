// routes/purchaseRequestRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/PurchaseRequestController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany, requireModule('purchasing'));

const LIST_STATUSES = [
  'draft', 'pending_approval', 'approved', 'returned_for_edit', 'rejected',
  'rfq_created', 'partially_ordered', 'ordered', 'closed', 'cancelled',
];

router.get(
  '/',
  authorize('purchase_requests.view'),
  [
    query('status').optional().isIn(LIST_STATUSES),
    query('priority').optional().isIn(['low', 'normal', 'high', 'urgent']),
    query('branch_id').optional().isUUID(),
    query('department_id').optional().isUUID(),
    query('project_id').optional().isUUID(),
    query('requested_by').optional().isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get('/:id', authorize('purchase_requests.view'), [param('id').isUUID()], validate, ctrl.getOne);

router.post(
  '/',
  authorize('purchase_requests.create'),
  [
    body('currency_id').isUUID(),
    body('request_date').optional().isISO8601(),
    body('required_date').optional({ nullable: true }).isISO8601(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('department_id').optional({ nullable: true }).isUUID(),
    body('warehouse_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('project_id').optional({ nullable: true }).isUUID(),
    body('priority').optional().isIn(['low', 'normal', 'high', 'urgent']),
    body('purpose').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
    body('items').isArray({ min: 1 }),
    body('items.*.description').isString().notEmpty(),
    body('items.*.requested_quantity').isFloat({ gt: 0 }),
    body('items.*.estimated_unit_price').optional().isFloat({ min: 0 }),
    body('items.*.product_id').optional({ nullable: true }).isUUID(),
    body('items.*.unit_id').optional({ nullable: true }).isUUID(),
    body('items.*.conversion_factor').optional().isFloat({ gt: 0 }),
    body('items.*.cost_center_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.create
);

router.put(
  '/:id',
  authorize('purchase_requests.update'),
  [
    param('id').isUUID(),
    body('currency_id').optional().isUUID(),
    body('items').optional().isArray(),
    body('items.*.description').optional().isString().notEmpty(),
    body('items.*.requested_quantity').optional().isFloat({ gt: 0 }),
  ],
  validate,
  ctrl.update
);

router.post('/:id/submit',  authorize('purchase_requests.submit'),  [param('id').isUUID()], validate, ctrl.submit);
router.post('/:id/reject',  authorize('purchase_requests.reject'),  [param('id').isUUID(), body('reason').optional().isString()], validate, ctrl.reject);
router.post('/:id/cancel',  authorize('purchase_requests.cancel'),  [param('id').isUUID()], validate, ctrl.cancel);
router.post(
  '/:id/convert-to-rfq',
  authorize('purchase_requests.convert_to_rfq'),
  [
    param('id').isUUID(),
    body('rfq_date').optional().isISO8601(),
    body('submission_deadline').optional({ nullable: true }).isISO8601(),
    body('title').optional().isString(),
    body('terms').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.convertToRfq
);

module.exports = router;