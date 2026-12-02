// routes/paymentAllocationRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/PaymentAllocationController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');

router.use(authenticate, requireCompany);

const VALID_ALLOCATION_STATUS = ['active', 'reversed'];

// ─── GET /payment-allocations/payment/:paymentId ───
router.get(
  '/payment/:paymentId',
  authorize('payments.view'),
  [
    param('paymentId').isUUID(),
    query('status').optional().isIn(VALID_ALLOCATION_STATUS),
  ],
  validate,
  ctrl.listByPayment
);

// ─── GET /payment-allocations/invoice/:invoiceId ───
router.get(
  '/invoice/:invoiceId',
  authorize('payments.view'),
  [
    param('invoiceId').isUUID(),
    query('status').optional().isIn(VALID_ALLOCATION_STATUS),
  ],
  validate,
  ctrl.listByInvoice
);

// ─── POST /payment-allocations/allocate ───
router.post(
  '/allocate',
  authorize('payments.create'),
  [
    body('payment_id').isUUID(),
    body('invoice_id').isUUID(),
    body('amount').isFloat({ gt: 0 }),
    body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 500 }),
  ],
  validate,
  ctrl.allocate
);

// ─── POST /payment-allocations/auto-allocate/:paymentId ───
router.post(
  '/auto-allocate/:paymentId',
  authorize('payments.create'),
  [param('paymentId').isUUID()],
  validate,
  ctrl.autoAllocate
);

// ─── POST /payment-allocations/:id/reverse ───
router.post(
  '/:id/reverse',
  authorize('payments.confirm'),
  [
    param('id').isUUID(),
    body('reason').optional().isString().trim().isLength({ max: 500 }),
  ],
  validate,
  ctrl.reverse
);

module.exports = router;
