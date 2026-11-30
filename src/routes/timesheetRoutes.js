// routes/timesheetRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/TimesheetController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

const VALID_TIMESHEET_STATUSES = ['draft', 'approved', 'rejected'];

router.use(authenticate, requireCompany, requireModule('services'));

router.get(
  '/',
  authorize('services.view'),
  [
    query('work_order_id').optional().isUUID(),
    query('employee_id').optional().isUUID(),
    query('status').optional().isIn(VALID_TIMESHEET_STATUSES),
    query('is_billable').optional().isBoolean(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
  ],
  validate,
  ctrl.listEntries
);

router.get(
  '/summary',
  authorize('services.view'),
  [
    query('work_order_id').optional().isUUID(),
    query('employee_id').optional().isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
  ],
  validate,
  ctrl.getSummary
);

router.get(
  '/:timesheetId',
  authorize('services.view'),
  [param('timesheetId').isUUID()],
  validate,
  ctrl.getEntryById
);

router.post(
  '/work-orders/:workOrderId',
  authorize('services.work_orders.manage'),
  [
    param('workOrderId').isUUID(),
    body('employee_id').isUUID(),
    body('work_date').optional({ nullable: true }).isISO8601(),
    body('start_time').optional({ nullable: true }).isString().trim(),
    body('end_time').optional({ nullable: true }).isString().trim(),
    body('hours_worked').isFloat({ gt: 0 }),
    body('hourly_cost_rate').optional().isFloat({ min: 0 }),
    body('hourly_bill_rate').optional().isFloat({ min: 0 }),
    body('is_billable').optional().isBoolean(),
    body('description').optional({ nullable: true }).isString(),
    body('auto_approve').optional().isBoolean(),
  ],
  validate,
  ctrl.logHours
);

router.patch(
  '/:timesheetId',
  authorize('services.work_orders.manage'),
  [
    param('timesheetId').isUUID(),
    body('employee_id').optional().isUUID(),
    body('work_date').optional({ nullable: true }).isISO8601(),
    body('start_time').optional({ nullable: true }).isString().trim(),
    body('end_time').optional({ nullable: true }).isString().trim(),
    body('hours_worked').optional().isFloat({ gt: 0 }),
    body('hourly_cost_rate').optional().isFloat({ min: 0 }),
    body('hourly_bill_rate').optional().isFloat({ min: 0 }),
    body('is_billable').optional().isBoolean(),
    body('description').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.updateEntry
);

router.post(
  '/:timesheetId/decision',
  authorize('services.timesheets.approve'),
  [
    param('timesheetId').isUUID(),
    body('decision').optional().isIn(['approved', 'rejected']),
    body('status').optional().isIn(['approved', 'rejected']),
  ],
  validate,
  ctrl.decide
);

router.delete(
  '/:timesheetId',
  authorize('services.work_orders.manage'),
  [param('timesheetId').isUUID()],
  validate,
  ctrl.removeDraft
);

module.exports = router;