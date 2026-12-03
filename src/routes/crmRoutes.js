// routes/crmRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const leadCtrl = require('../controllers/LeadController');
const oppCtrl = require('../controllers/SalesOpportunityController');
const activityCtrl = require('../controllers/CrmActivityController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const Lead = require('../models/Lead');
const SalesOpportunity = require('../models/SalesOpportunity');
const CrmActivity = require('../models/CrmActivity');

router.use(authenticate, requireCompany, requireModule('crm'));

// ═══════════════════════════════════════════════════════════════
// Leads
// ═══════════════════════════════════════════════════════════════
router.get(
  '/leads',
  authorize('crm.leads.view'),
  [
    query('status').optional().isIn(Lead.VALID_LEAD_STATUSES),
    query('priority').optional().isIn(Lead.VALID_PRIORITIES),
    query('lead_source').optional().isIn(Lead.VALID_LEAD_SOURCES),
    query('assigned_to').optional().isUUID(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  leadCtrl.list
);

router.get(
  '/leads/:id',
  authorize('crm.leads.view'),
  [param('id').isUUID()],
  validate,
  leadCtrl.getOne
);

router.post(
  '/leads',
  authorize('crm.leads.manage'),
  [
    body('first_name').isString().trim().notEmpty().isLength({ max: 100 }),
    body('last_name').optional({ nullable: true }).isString().trim(),
    body('company_name').optional({ nullable: true }).isString().trim(),
    body('email').optional({ nullable: true }).isEmail(),
    body('phone').optional({ nullable: true }).isString().trim(),
    body('mobile').optional({ nullable: true }).isString().trim(),
    body('lead_source').optional().isIn(Lead.VALID_LEAD_SOURCES),
    body('priority').optional().isIn(Lead.VALID_PRIORITIES),
    body('assigned_to').optional({ nullable: true }).isUUID(),
    body('next_follow_up_date').optional({ nullable: true }).isISO8601(),
  ],
  validate,
  leadCtrl.create
);

router.patch(
  '/leads/:id',
  authorize('crm.leads.manage'),
  [
    param('id').isUUID(),
    body('first_name').optional().isString().trim().notEmpty(),
    body('lead_source').optional().isIn(Lead.VALID_LEAD_SOURCES),
    body('priority').optional().isIn(Lead.VALID_PRIORITIES),
    body('lead_status').optional().isIn(Lead.VALID_LEAD_STATUSES),
  ],
  validate,
  leadCtrl.update
);

router.delete(
  '/leads/:id',
  authorize('crm.leads.manage'),
  [param('id').isUUID()],
  validate,
  leadCtrl.remove
);

router.post(
  '/leads/:id/convert',
  authorize('crm.leads.manage'),
  [param('id').isUUID()],
  validate,
  leadCtrl.convertToCustomer
);

// ═══════════════════════════════════════════════════════════════
// Opportunities
// ═══════════════════════════════════════════════════════════════
router.get(
  '/opportunities',
  authorize('crm.opportunities.view'),
  [
    query('status').optional().isIn(SalesOpportunity.VALID_OPP_STATUSES),
    query('stage_id').optional().isUUID(),
    query('assigned_to').optional().isUUID(),
    query('customer_id').optional().isUUID(),
    query('search').optional().isString().trim().isLength({ max: 100 }),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  oppCtrl.list
);

router.get(
  '/opportunities/:id',
  authorize('crm.opportunities.view'),
  [param('id').isUUID()],
  validate,
  oppCtrl.getOne
);

router.post(
  '/opportunities',
  authorize('crm.opportunities.manage'),
  [
    body('opportunity_name').isString().trim().notEmpty().isLength({ max: 255 }),
    body('lead_id').optional({ nullable: true }).isUUID(),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('stage_id').optional().isUUID(),
    body('expected_revenue').optional().isFloat({ min: 0 }),
    body('expected_close_date').optional({ nullable: true }).isISO8601(),
    body('assigned_to').optional().isUUID(),
  ],
  validate,
  oppCtrl.create
);

router.patch(
  '/opportunities/:id',
  authorize('crm.opportunities.manage'),
  [
    param('id').isUUID(),
    body('opportunity_name').optional().isString().trim().notEmpty(),
    body('stage_id').optional().isUUID(),
    body('expected_revenue').optional().isFloat({ min: 0 }),
    body('status').optional().isIn(SalesOpportunity.VALID_OPP_STATUSES),
  ],
  validate,
  oppCtrl.update
);

router.delete(
  '/opportunities/:id',
  authorize('crm.opportunities.manage'),
  [param('id').isUUID()],
  validate,
  oppCtrl.remove
);

// ═══════════════════════════════════════════════════════════════
// Stages
// ═══════════════════════════════════════════════════════════════
router.get(
  '/stages',
  authorize('crm.view'),
  oppCtrl.listStages
);

// ═══════════════════════════════════════════════════════════════
// Activities
// ═══════════════════════════════════════════════════════════════
router.get(
  '/activities',
  authorize('crm.activities.view'),
  [
    query('activity_type').optional().isIn(CrmActivity.VALID_ACTIVITY_TYPES),
    query('status').optional().isIn(CrmActivity.VALID_ACTIVITY_STATUSES),
    query('lead_id').optional().isUUID(),
    query('opportunity_id').optional().isUUID(),
    query('customer_id').optional().isUUID(),
    query('assigned_to').optional().isUUID(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  activityCtrl.list
);

router.post(
  '/activities',
  authorize('crm.activities.manage'),
  [
    body('activity_type').isIn(CrmActivity.VALID_ACTIVITY_TYPES),
    body('activity_date').isISO8601(),
    body('subject').isString().trim().notEmpty().isLength({ max: 255 }),
    body('lead_id').optional({ nullable: true }).isUUID(),
    body('opportunity_id').optional({ nullable: true }).isUUID(),
    body('customer_id').optional({ nullable: true }).isUUID(),
    body('duration_minutes').optional({ nullable: true }).isInt({ min: 1 }),
    body('status').optional().isIn(CrmActivity.VALID_ACTIVITY_STATUSES),
    body('assigned_to').optional({ nullable: true }).isUUID(),
  ],
  validate,
  activityCtrl.create
);

router.patch(
  '/activities/:id',
  authorize('crm.activities.manage'),
  [
    param('id').isUUID(),
    body('activity_type').optional().isIn(CrmActivity.VALID_ACTIVITY_TYPES),
    body('status').optional().isIn(CrmActivity.VALID_ACTIVITY_STATUSES),
  ],
  validate,
  activityCtrl.update
);

module.exports = router;