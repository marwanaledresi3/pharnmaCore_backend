// routes/contractBillingRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/ContractBillingController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

const VALID_SCHEDULE_STATUSES = ['scheduled', 'invoiced', 'skipped', 'cancelled'];

router.use(authenticate, requireCompany, requireModule('services'));

router.get(
  '/schedules',
  authorize('services.view'),
  [
    query('contract_id').optional().isUUID(),
    query('customer_id').optional().isUUID(),
    query('status').optional().isIn(VALID_SCHEDULE_STATUSES),
    query('billing_from').optional().isISO8601(),
    query('billing_to').optional().isISO8601(),
    query('due_from').optional().isISO8601(),
    query('due_to').optional().isISO8601(),
  ],
  validate,
  ctrl.listSchedules
);

router.get(
  '/schedules/summary',
  authorize('services.view'),
  [query('contract_id').optional().isUUID()],
  validate,
  ctrl.getSummary
);

router.get(
  '/schedules/due',
  authorize('services.contracts.bill'),
  [
    query('as_of_date').optional().isISO8601(),
    query('due_before').optional().isISO8601(),
  ],
  validate,
  ctrl.listDueSchedules
);

router.get(
  '/contracts/:contractId/schedules',
  authorize('services.view'),
  [
    param('contractId').isUUID(),
    query('status').optional().isIn(VALID_SCHEDULE_STATUSES),
    query('billing_from').optional().isISO8601(),
    query('billing_to').optional().isISO8601(),
    query('due_from').optional().isISO8601(),
    query('due_to').optional().isISO8601(),
  ],
  validate,
  ctrl.listSchedules
);

router.get(
  '/contracts/:contractId/schedules/summary',
  authorize('services.view'),
  [param('contractId').isUUID()],
  validate,
  ctrl.getSummary
);

router.post(
  '/contracts/:contractId/schedules/generate',
  authorize('services.contracts.bill'),
  [param('contractId').isUUID()],
  validate,
  ctrl.generateSchedule
);

router.post(
  '/schedules/:scheduleId/post',
  authorize('services.contracts.bill'),
  [param('scheduleId').isUUID()],
  validate,
  ctrl.postBilling
);

router.post(
  '/schedules/:scheduleId/skip',
  authorize('services.contracts.bill'),
  [
    param('scheduleId').isUUID(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.skipInstallment
);

router.post(
  '/schedules/:scheduleId/unskip',
  authorize('services.contracts.bill'),
  [
    param('scheduleId').isUUID(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.unskipInstallment
);

module.exports = router;