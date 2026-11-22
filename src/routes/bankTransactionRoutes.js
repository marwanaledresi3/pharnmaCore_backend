// routes/bankTransactionRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/BankTransactionController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');

router.use(authenticate, requireCompany);

const TX_TYPES = [
  'receipt', 'payment', 'deposit', 'withdrawal',
  'transfer_in', 'transfer_out', 'cheque_collection', 'cheque_payment',
  'bank_fee', 'bank_interest', 'adjustment',
];
const TX_STATUSES = ['draft', 'posted', 'cancelled'];

router.get(
  '/',
  authorize('bank_transactions.view'),
  [
    query('bank_account_id').optional().isUUID(),
    query('transaction_type').optional().isIn(TX_TYPES),
    query('direction').optional().isIn(['in', 'out']),
    query('status').optional().isIn(TX_STATUSES),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('search').optional().isString().trim().isLength({ max: 150 }),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get(
  '/:id',
  authorize('bank_transactions.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.post(
  '/',
  authorize('bank_transactions.create'),
  [
    body('bank_account_id').isUUID(),
    body('transaction_type').isIn(TX_TYPES),
    body('amount').isFloat({ gt: 0 }),
    body('direction').optional().isIn(['in', 'out']),
    body('transaction_date').optional().isISO8601(),
    body('value_date').optional().isISO8601(),
    body('exchange_rate').optional().isFloat({ gt: 0 }),
    body('counter_account_id').optional({ nullable: true }).isUUID(),
    body('reference_number').optional({ nullable: true }).isString().isLength({ max: 100 }),
    body('description').optional({ nullable: true }).isString(),
    body('idempotency_key').optional({ nullable: true }).isString().isLength({ max: 100 }),
    body('auto_post').optional().isBoolean(),
  ],
  validate,
  ctrl.create
);

router.post(
  '/:id/post',
  authorize('bank_transactions.post'),
  [param('id').isUUID()],
  validate,
  ctrl.post
);

router.post(
  '/:id/cancel',
  authorize('bank_transactions.post'),
  [
    param('id').isUUID(),
    body('reason').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.cancel
);

module.exports = router;