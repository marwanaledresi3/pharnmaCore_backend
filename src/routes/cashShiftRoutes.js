// routes/cashShiftRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/CashShiftController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');

router.use(authenticate, requireCompany);

const SHIFT_STATUSES = ['open', 'pending_review', 'closed'];

// الصناديق المسموح بها للمستخدم الحالي
router.get(
  '/authorized-registers',
  authorize('cash_registers.view'),
  ctrl.listAuthorizedRegisters
);

// تعيين أمناء الصناديق
router.put(
  '/registers/:cashRegisterId/users',
  authorize('cash_registers.manage'),
  [
    param('cashRegisterId').isUUID(),
    body('users').isArray({ min: 1 }),
    body('users.*.user_id').isUUID(),
    body('users.*.can_view').optional().isBoolean(),
    body('users.*.can_operate').optional().isBoolean(),
    body('users.*.can_open_shift').optional().isBoolean(),
    body('users.*.can_close_shift').optional().isBoolean(),
    body('users.*.can_approve_shift').optional().isBoolean(),
  ],
  validate,
  ctrl.assignUsers
);

router.get(
  '/active/:cashRegisterId',
  authorize('cash_registers.view'),
  [param('cashRegisterId').isUUID()],
  validate,
  ctrl.getActiveForRegister
);

router.post(
  '/open',
  authorize('cash_shifts.open'),
  [
    body('cash_register_id').isUUID(),
    body('opening_balance').optional({ nullable: true }).isFloat({ min: 0 }),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.openShift
);

router.get(
  '/',
  authorize('cash_registers.view'),
  [
    query('cash_register_id').optional().isUUID(),
    query('status').optional().isIn(SHIFT_STATUSES),
    query('opened_by').optional().isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get(
  '/:id',
  authorize('cash_registers.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.post(
  '/:id/close',
  authorize('cash_shifts.close'),
  [
    param('id').isUUID(),
    body('actual_closing_balance').isFloat({ min: 0 }),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.closeShift
);

router.post(
  '/:id/approve-close',
  authorize('cash_shifts.approve'),
  [
    param('id').isUUID(),
    body('review_notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.approveClose
);

module.exports = router;