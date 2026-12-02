// routes/paymentRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/PaymentController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');

router.use(authenticate, requireCompany);

const PAYMENT_METHODS = ['cash', 'bank', 'cheque', 'card', 'wallet', 'credit_balance'];
const PAYMENT_STATUSES = ['draft', 'pending_approval', 'approved', 'confirmed', 'rejected', 'cancelled'];

router.get(
  '/',
  authorize('payments.view'),
  [
    query('invoice_id').optional().isUUID(),
    query('customer_id').optional().isUUID(),
    query('supplier_id').optional().isUUID(),
    query('cash_register_id').optional().isUUID(),
    query('bank_account_id').optional().isUUID(),
    query('cash_register_shift_id').optional().isUUID(),
    query('payment_type').optional().isIn(['receive', 'pay', 'refund', 'credit_apply']),
    query('method').optional().isIn(PAYMENT_METHODS),
    query('status').optional().isIn(PAYMENT_STATUSES),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('search').optional().isString().trim(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get(
  '/:id',
  authorize('payments.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.post(
  '/',
  authorize('payments.create'),
  [
    body('invoice_id').optional({ nullable: true }).isUUID(),
    body('supplier_id').optional({ nullable: true }).isUUID(),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('counter_account_id').optional({ nullable: true }).isUUID(),
    body('party_name').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
    body('cash_register_id').optional({ nullable: true }).isUUID(),
    body('bank_account_id').optional({ nullable: true }).isUUID(),
    body('cash_register_shift_id').optional({ nullable: true }).isUUID(),
    body('currency_id').optional({ nullable: true }).isUUID(),
    body('exchange_rate').optional().isFloat({ gt: 0 }),
    body('amount').isFloat({ gt: 0 }),
    body('payment_type')
      .optional()
      .isIn(['receive', 'pay'])
      .custom((value, { req }) => {
        if (req.body.invoice_id && !value) {
          throw new Error('payment_type is required when invoice_id is provided');
        }
        return true;
      }),
    body('payment_date').optional().isISO8601(),
    body('method').optional().isIn(PAYMENT_METHODS),
    body('reference').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
    body('external_reference').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
    body('description').optional({ nullable: true }).isString().trim().isLength({ max: 500 }),
    body('cash_account_id').optional({ nullable: true }).isUUID(),
    body('idempotency_key').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
    body('auto_confirm').optional().isBoolean(),
  ],
  validate,
  ctrl.create
);

router.post('/:id/submit', authorize('payments.create'), [param('id').isUUID()], validate, ctrl.submit);
router.post('/:id/approve', authorize('payments.confirm'), [param('id').isUUID()], validate, ctrl.approve);
router.post('/:id/reject', authorize('payments.confirm'), [param('id').isUUID(), body('reason').optional().isString()], validate, ctrl.reject);
router.post('/:id/confirm', authorize('payments.confirm'), [param('id').isUUID()], validate, ctrl.confirm);
router.post('/:id/cancel', authorize('payments.cancel'), [param('id').isUUID(), body('reason').optional().isString()], validate, ctrl.cancel);

router.delete(
  '/:id',
  authorize('payments.delete'),
  [param('id').isUUID()],
  validate,
  ctrl.remove
);

router.post(
  '/refund',
  authorize('payments.create'),
  [
    body('customer_id').isUUID(),
    body('amount').isFloat({ gt: 0 }),
    body('return_id').optional({ nullable: true }).isUUID(),
    body('cash_register_id').optional({ nullable: true }).isUUID(),
    body('bank_account_id').optional({ nullable: true }).isUUID(),
    body('cash_register_shift_id').optional({ nullable: true }).isUUID(),
    body('payment_date').optional().isISO8601(),
    body('method').optional().isIn(PAYMENT_METHODS),
    body('cash_account_id').optional({ nullable: true }).isUUID(),
    body('reference').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
  ],
  validate,
  ctrl.refundToCustomer
);

router.post(
  '/apply-credit',
  authorize('payments.create'),
  [
    body('invoice_id').isUUID(),
    body('amount').isFloat({ gt: 0 }),
  ],
  validate,
  ctrl.applyCredit
);

module.exports = router;