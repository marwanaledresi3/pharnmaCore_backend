// routes/salesQuotationRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/SalesQuotationController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany, requireModule('sales'));

const SQ_STATUSES = [
  'draft', 'pending_approval', 'approved', 'returned_for_edit',
  'sent', 'accepted', 'converted', 'rejected', 'expired', 'cancelled',
];

router.get(
  '/',
  authorize('sales_quotations.view'),
  [
    query('status').optional().isIn(SQ_STATUSES),
    query('customer_id').optional().isUUID(),
    query('branch_id').optional().isUUID(),
    query('project_id').optional().isUUID(),
    query('salesperson_employee_id').optional().isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get('/:id', authorize('sales_quotations.view'), [param('id').isUUID()], validate, ctrl.getOne);

router.post(
  '/',
  authorize('sales_quotations.create'),
  [
    body('currency_id').isUUID(),
    body('valid_until').isISO8601(),
    body('quotation_date').optional().isISO8601(),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('prospect_name').optional({ nullable: true }).isString(),
    body('prospect_phone').optional({ nullable: true }).isString(),
    body('prospect_email').optional({ nullable: true }).isEmail(),
    body('warehouse_id').optional({ nullable: true }).isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('project_id').optional({ nullable: true }).isUUID(),
    body('salesperson_employee_id').optional({ nullable: true }).isUUID(),
    body('parent_quotation_id').optional({ nullable: true }).isUUID(),
    body('exchange_rate').optional().isFloat({ gt: 0 }),
    body('payment_terms_days').optional().isInt({ min: 0 }),
    body('discount_amount').optional().isFloat({ min: 0 }),
    body('terms_and_conditions').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
    body('items').isArray({ min: 1 }),
    body('items.*.product_id').isUUID(),
    body('items.*.quantity').isFloat({ gt: 0 }),
    body('items.*.unit_price').isFloat({ min: 0 }),
    body('items.*.bonus_quantity').optional().isFloat({ min: 0 }),
    body('items.*.discount_rate').optional().isFloat({ min: 0, max: 100 }),
    body('items.*.tax_rate').optional().isFloat({ min: 0, max: 100 }),
    body('items.*.unit_id').optional({ nullable: true }).isUUID(),
    body('items.*.conversion_factor').optional().isFloat({ gt: 0 }),
    body('items.*.cost_center_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.create
);

router.put(
  '/:id',
  authorize('sales_quotations.update'),
  [
    param('id').isUUID(),
    body('items').optional().isArray(),
    body('discount_amount').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.update
);

router.post('/:id/submit',       authorize('sales_quotations.submit'),  [param('id').isUUID()], validate, ctrl.submit);
router.post('/:id/reject',       authorize('sales_quotations.approve'), [param('id').isUUID(), body('reason').optional().isString()], validate, ctrl.reject);
router.post('/:id/send',         authorize('sales_quotations.send'),    [param('id').isUUID()], validate, ctrl.send);
router.post('/:id/accept',       authorize('sales_quotations.accept'),  [param('id').isUUID()], validate, ctrl.accept);
router.post('/:id/expire',       authorize('sales_quotations.update'),  [param('id').isUUID()], validate, ctrl.expire);
router.post('/:id/cancel',       authorize('sales_quotations.cancel'),  [param('id').isUUID()], validate, ctrl.cancel);

router.post(
  '/:id/convert-to-so',
  authorize('sales_quotations.convert_to_so'),
  [
    param('id').isUUID(),
    body('so_prefix').optional().isString(),
  ],
  validate,
  ctrl.convertToSo
);

module.exports = router;