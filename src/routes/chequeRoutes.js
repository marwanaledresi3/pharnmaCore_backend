// routes/chequeRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/ChequeController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');

router.use(authenticate, requireCompany);

const CHEQUE_STATUSES = [
  'draft', 'issued', 'received', 'deposited',
  'under_collection', 'collected', 'returned', 'cancelled',
];

router.get(
  '/',
  authorize('cheques.view'),
  [
    query('cheque_type').optional().isIn(['incoming', 'outgoing']),
    query('status').optional().isIn(CHEQUE_STATUSES),
    query('bank_account_id').optional().isUUID(),
    query('customer_id').optional().isUUID(),
    query('supplier_id').optional().isUUID(),
    query('due_from').optional().isISO8601(),
    query('due_to').optional().isISO8601(),
    query('search').optional().isString().trim().isLength({ max: 150 }),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get(
  '/:id',
  authorize('cheques.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.post(
  '/',
  authorize('cheques.manage'),
  [
    body('cheque_type').isIn(['incoming', 'outgoing']),
    body('cheque_number').isString().trim().notEmpty().isLength({ max: 50 }),
    body('amount').isFloat({ gt: 0 }),
    body('issue_date').isISO8601(),
    body('due_date').isISO8601(),
    body('bank_account_id').optional({ nullable: true }).isUUID(),
    body('drawer_bank_name').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('drawer_name').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
    body('beneficiary_name').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('supplier_id').optional({ nullable: true }).isUUID(),
    body('currency_id').optional({ nullable: true }).isUUID(),
    body('exchange_rate').optional().isFloat({ gt: 0 }),
    body('payment_id').optional({ nullable: true }).isUUID(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.create
);

router.post(
  '/:id/transition',
  authorize('cheques.manage'),
  [
    param('id').isUUID(),
    body('target_status').isIn([
      'received', 'deposited', 'issued',
      'under_collection', 'collected', 'returned', 'cancelled',
    ]),
    body('bank_account_id').optional({ nullable: true }).isUUID(),
    body('counter_account_id').optional({ nullable: true }).isUUID(),
    body('action_date').optional().isISO8601(),
    body('reason').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.transition
);

module.exports = router;