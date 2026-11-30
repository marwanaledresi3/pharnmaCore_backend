// routes/custodyRoutes.js
const express = require('express');
const router = express.Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/custodyController');
const { authenticate, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate);

const CUSTODY_KINDS = ['cash', 'in_kind', 'advance'];
const CUSTODY_STATUSES = ['active', 'partially_settled', 'settled', 'closed', 'cancelled', 'draft', 'pending'];
const CUSTODY_TX_TYPES = ['spend', 'return', 'settle', 'adjustment'];

// أنواع العهد
router.get('/types', authorize('custody.read'), ctrl.listCustodyTypes);
router.post(
  '/types',
  authorize('custody.create'),
  [
    body('name').isString().trim().notEmpty().withMessage('اسم نوع العهدة مطلوب'),
    body('code').optional({ nullable: true }).isString().trim().isLength({ max: 30 }),
    body('kind').isIn(CUSTODY_KINDS).withMessage('نوع العهدة غير صالح'),
    body('requires_settlement').optional().isBoolean(),
  ],
  validate,
  ctrl.createCustodyType
);

// العهد وحركاتها
router.get(
  '/',
  authorize('custody.read'),
  [
    query('status').optional().isIn(CUSTODY_STATUSES),
    query('holder_employee_id').optional().isUUID(),
    query('custody_type_id').optional().isUUID(),
    query('project_id').optional().isUUID(),
    query('search').optional().isString().trim().isLength({ max: 200 }),
  ],
  validate,
  ctrl.listCustodies
);

router.get(
  '/:id',
  authorize('custody.read'),
  [param('id').isUUID()],
  validate,
  ctrl.getCustodyById
);

router.post(
  '/',
  authorize('custody.create'),
  [
    body('custody_number').optional({ nullable: true }).isString().trim().isLength({ max: 60 }),
    body('custody_type_id').isUUID().withMessage('نوع العهدة مطلوب'),
    body('holder_employee_id').isUUID().withMessage('الموظف المستلم للعهدة مطلوب'),
    body('project_id').optional({ nullable: true }).isUUID(),
    body('amount').optional().isFloat({ min: 0 }),
    body('currency_id').optional({ nullable: true }).isUUID(),
    body('description').optional({ nullable: true }).isString().trim().isLength({ max: 500 }),
    body('issued_date').optional({ nullable: true }).isISO8601(),
    body('due_date').optional({ nullable: true }).isISO8601(),
    body('account_id').optional({ nullable: true }).isUUID(),
    body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 1000 }),
    body('items').optional().isArray(),
  ],
  validate,
  ctrl.createCustody
);

router.post(
  '/:id/transactions',
  authorize('custody.settle'),
  [
    param('id').isUUID(),
    body('transaction_type').isIn(CUSTODY_TX_TYPES).withMessage('نوع حركة العهدة غير صالح'),
    body('transaction_date').optional({ nullable: true }).isISO8601(),
    body('amount').optional().isFloat({ min: 0 }),
    body('expense_category').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
    body('expense_account_id').optional({ nullable: true }).isUUID(),
    body('description').optional({ nullable: true }).isString().trim().isLength({ max: 500 }),
    body('reference_type').optional({ nullable: true }).isString().trim().isLength({ max: 100 }),
    body('reference_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.addCustodyTransaction
);

// السلف والأقساط
router.get('/advances/list', authorize('advances.read'), ctrl.listAdvances);

router.get(
  '/advances/:id',
  authorize('advances.read'),
  [param('id').isUUID()],
  validate,
  ctrl.getAdvanceById
);

router.post(
  '/advances',
  authorize('advances.create'),
  [
    body('employee_id').isUUID().withMessage('الموظف مطلوب'),
    body('amount').isFloat({ gt: 0 }).withMessage('مبلغ السلفة يجب أن يكون أكبر من 0'),
    body('currency_id').optional({ nullable: true }).isUUID(),
    body('exchange_rate').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('installments_count').optional().isInt({ min: 1 }),
    body('installment_amount').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('request_date').optional({ nullable: true }).isISO8601(),
    body('first_installment_date').optional({ nullable: true }).isISO8601(),
    body('receivable_account_id').optional({ nullable: true }).isUUID(),
    body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 1000 }),
  ],
  validate,
  ctrl.createAdvance
);

router.post(
  '/advances/:id/approve',
  authorize('advances.approve'),
  [param('id').isUUID(), body('approval_date').optional({ nullable: true }).isISO8601()],
  validate,
  ctrl.approveAdvance
);

router.post(
  '/advances/:id/reject',
  authorize('advances.approve'),
  [param('id').isUUID(), body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 1000 })],
  validate,
  ctrl.rejectAdvance
);

router.post(
  '/advances/:id/cancel',
  authorize('advances.approve'),
  [param('id').isUUID(), body('notes').optional({ nullable: true }).isString().trim().isLength({ max: 1000 })],
  validate,
  ctrl.cancelAdvance
);

router.post(
  '/advances/installments/:installmentId/pay',
  authorize('advances.pay'),
  [
    param('installmentId').isUUID(),
    body('amount').optional({ nullable: true }).isFloat({ gt: 0 }),
    body('paid_date').optional({ nullable: true }).isISO8601(),
    body('payment_account_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.payInstallment
);

module.exports = router;