// routes/paymentGroupRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/PaymentGroupController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');

router.use(authenticate, requireCompany);

const VALID_DIRECTIONS = ['in', 'out'];
const VALID_PARTY_TYPES = ['customer', 'supplier'];
const VALID_STATUSES = ['draft', 'confirmed', 'cancelled'];
const VALID_LINE_METHODS = ['cash', 'bank', 'cheque', 'card', 'wallet', 'credit_balance'];

// ─── GET /payment-groups ───
router.get(
  '/',
  authorize('payments.view'),
  [
    query('direction').optional().isIn(VALID_DIRECTIONS),
    query('party_type').optional().isIn(VALID_PARTY_TYPES),
    query('customer_id').optional().isUUID(),
    query('supplier_id').optional().isUUID(),
    query('status').optional().isIn(VALID_STATUSES),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('search').optional().isString().trim(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

// ─── GET /payment-groups/:id ───
router.get(
  '/:id',
  authorize('payments.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

// ─── POST /payment-groups ───
router.post(
  '/',
  authorize('payments.create'),
  [
    body('direction').isIn(VALID_DIRECTIONS).withMessage('direction مطلوب (in/out)'),
    body('party_type').isIn(VALID_PARTY_TYPES).withMessage('party_type مطلوب'),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('supplier_id').optional({ nullable: true }).isUUID(),
    body('currency_id').isUUID().withMessage('currency_id مطلوب'),
    body('exchange_rate').optional().isFloat({ gt: 0 }),
    body('group_date').optional().isISO8601(),
    body('invoice_id').optional({ nullable: true }).isUUID(),
    body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 1000 }),
    body('idempotency_key').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
    // البنود
    body('lines').isArray({ min: 1 }).withMessage('lines مطلوب (بند واحد على الأقل)'),
    body('lines.*.method').isIn(VALID_LINE_METHODS),
    body('lines.*.amount').isFloat({ gt: 0 }),
    body('lines.*.cash_register_id').optional({ nullable: true }).isUUID(),
    body('lines.*.cash_register_shift_id').optional({ nullable: true }).isUUID(),
    body('lines.*.bank_account_id').optional({ nullable: true }).isUUID(),
    body('lines.*.source_payment_id').optional({ nullable: true }).isUUID(),
    // حقول الشيكات
    body('lines.*.cheque_number').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('lines.*.cheque_issue_date').optional({ nullable: true }).isISO8601(),
    body('lines.*.cheque_due_date').optional({ nullable: true }).isISO8601(),
    body('lines.*.drawer_bank_name').optional({ nullable: true }).isString().trim().isLength({ max: 150 }),
    body('lines.*.drawer_name').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
    body('lines.*.beneficiary_name').optional({ nullable: true }).isString().trim().isLength({ max: 200 }),
    body('lines.*.reference').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
    body('lines.*.notes').optional({ nullable: true }).isString().trim().isLength({ max: 500 }),
    // الأهداف (اختياري)
    body('targets').optional().isArray(),
    body('targets.*.invoice_id').optional().isUUID(),
    body('targets.*.allocated_amount').optional().isFloat({ gt: 0 }),
  ],
  validate,
  ctrl.create
);

// ─── POST /payment-groups/:id/confirm ───
router.post(
  '/:id/confirm',
  authorize('payments.confirm'),
  [param('id').isUUID()],
  validate,
  ctrl.confirm
);

// ─── POST /payment-groups/:id/cancel ───
router.post(
  '/:id/cancel',
  authorize('payments.cancel'),
  [
    param('id').isUUID(),
    body('reason').optional().isString().trim().isLength({ max: 500 }),
  ],
  validate,
  ctrl.cancel
);

module.exports = router;
