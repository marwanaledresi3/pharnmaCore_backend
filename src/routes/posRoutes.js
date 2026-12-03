// routes/posRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/PosController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const PosTransaction = require('../models/PosTransaction');

router.use(authenticate, requireCompany, requireModule('pos'));

// ═══════════════════════════════════════════════════════════════
// Sessions
// ═══════════════════════════════════════════════════════════════
router.get(
  '/sessions',
  authorize('pos.view'),
  [
    query('status').optional().isIn(['open', 'closing', 'closed', 'cancelled']),
    query('cash_register_id').optional().isUUID(),
  ],
  validate,
  ctrl.listSessions
);

router.post(
  '/sessions',
  authorize('pos.manage_sessions'),
  [
    body('cash_register_id').isUUID(),
    body('bank_account_id').optional({ nullable: true }).isUUID(),
    body('warehouse_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('idempotency_key').optional({ nullable: true }).isString().isLength({ max: 100 }),
    body('cash_register_shift_id').optional({ nullable: true }).isUUID(),
    body('opening_balance').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.openSession
);

router.post(
  '/sessions/:id/close',
  authorize('pos.manage_sessions'),
  [
    param('id').isUUID(),
    body('closing_balance').isFloat({ min: 0 }),
    body('notes').optional().isString(),
  ],
  validate,
  ctrl.closeSession
);

// ═══════════════════════════════════════════════════════════════
// Transactions
// ═══════════════════════════════════════════════════════════════
router.get(
  '/transactions',
  authorize('pos.view'),
  [
    query('pos_session_id').optional().isUUID(),
    query('status').optional().isIn(PosTransaction.VALID_TX_STATUSES),
    query('payment_method').optional().isIn(PosTransaction.VALID_PAYMENT_METHODS),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.listTransactions
);

router.get(
  '/transactions/:id',
  authorize('pos.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getTransaction
);

router.post(
  '/transactions',
  authorize('pos.operate'),
  [
    body('pos_session_id').isUUID(),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('customer_name').optional({ nullable: true }).isString().trim(),
    body('customer_phone').optional({ nullable: true }).isString().trim(),
    body('prescription_id').optional({ nullable: true }).isUUID(),
    body('payment_method').isIn(PosTransaction.VALID_PAYMENT_METHODS),
    body('patient').optional().isObject(),
    body('pharma_override').optional({ nullable: true }).isObject(),
    body('pharma_override.check_id').optional().isUUID(),
    body('pharma_override.reason').optional().isString().isLength({ max: 1000 }),
    body('pharma_override.ack_keys').optional().isArray({ max: 200 }),
    body('pharma_override.ack_keys.*').optional().isString().isLength({ max: 64 }),
    body('paid_amount').optional().isFloat({ min: 0 }),
    body('discount_rate').optional().isFloat({ min: 0, max: 100 }),
    body('items').isArray({ min: 1 }),
    body('items.*.product_id').isUUID(),
    body('items.*.unit_id').optional({ nullable: true }).isUUID(),
    body('items.*.quantity').isFloat({ gt: 0 }),
    body('items.*.unit_price').optional().isFloat({ min: 0 }),
    body('items.*.discount_rate').optional().isFloat({ min: 0, max: 100 }),
    body('items.*.batch_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.createTransaction
);

router.post(
  '/transactions/:id/void',
  authorize('pos.void_transaction'),
  [param('id').isUUID()],
  validate,
  ctrl.voidTransaction
);

module.exports = router;