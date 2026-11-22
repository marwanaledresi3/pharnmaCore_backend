// routes/approvalWorkflowRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/ApprovalWorkflowController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');
const { VALID_DOCUMENT_TYPES } = require('../models/ApprovalWorkflow');

router.use(authenticate, requireCompany);

const CONDITION_FIELDS = [
  'amount', 'branch_id', 'department_id', 'currency_id',
  'payment_type', 'discount_rate', 'difference_amount', 'category', 'custom_field',
];
const CONDITION_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'between'];
const APPROVER_TYPES = ['user', 'role', 'direct_manager', 'department_manager', 'branch_manager'];

router.get(
  '/',
  authorize('approvals.workflows_manage'),
  [
    query('document_type').optional().isIn(VALID_DOCUMENT_TYPES),
    query('is_active').optional().isBoolean(),
    query('search').optional().isString().trim(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get(
  '/:id',
  authorize('approvals.workflows_manage'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.post(
  '/',
  authorize('approvals.workflows_manage'),
  [
    body('name').isString().trim().notEmpty().isLength({ max: 200 }),
    body('code').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('document_type').isIn(VALID_DOCUMENT_TYPES),
    body('priority').optional().isInt({ min: 1, max: 10000 }),
    body('allow_self_approval').optional().isBoolean(),
    body('on_resubmit_mode').optional().isIn(['restart', 'resume_from_returned_step']),
    body('auto_approve_if_no_steps').optional().isBoolean(),
    body('is_active').optional().isBoolean(),
    body('conditions').optional().isArray(),
    body('conditions.*.field_name').isIn(CONDITION_FIELDS),
    body('conditions.*.operator').isIn(CONDITION_OPS),
    body('conditions.*.value_json').exists(),
    body('steps').isArray({ min: 1 }),
    body('steps.*.step_order').isInt({ min: 1 }),
    body('steps.*.step_name').isString().trim().notEmpty().isLength({ max: 150 }),
    body('steps.*.execution_mode').optional().isIn(['sequential', 'parallel']),
    body('steps.*.parallel_completion_rule').optional().isIn(['all', 'any_one']),
    body('steps.*.approver_type').isIn(APPROVER_TYPES),
    body('steps.*.approver_user_id').optional({ nullable: true }).isUUID(),
    body('steps.*.approver_role_id').optional({ nullable: true }).isUUID(),
    body('steps.*.min_amount').optional({ nullable: true }).isFloat({ min: 0 }),
    body('steps.*.max_amount').optional({ nullable: true }).isFloat({ min: 0 }),
    body('steps.*.sla_hours').optional({ nullable: true }).isInt({ min: 1 }),
    body('steps.*.can_skip_if_requester_is_approver').optional().isBoolean(),
  ],
  validate,
  ctrl.create
);

router.put(
  '/:id',
  authorize('approvals.workflows_manage'),
  [
    param('id').isUUID(),
    body('name').optional().isString().trim().notEmpty().isLength({ max: 200 }),
    body('code').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('priority').optional().isInt({ min: 1, max: 10000 }),
    body('allow_self_approval').optional().isBoolean(),
    body('on_resubmit_mode').optional().isIn(['restart', 'resume_from_returned_step']),
    body('auto_approve_if_no_steps').optional().isBoolean(),
    body('is_active').optional().isBoolean(),
    body('conditions').optional().isArray(),
    body('steps').optional().isArray({ min: 1 }),
  ],
  validate,
  ctrl.update
);

router.delete(
  '/:id',
  authorize('approvals.workflows_manage'),
  [param('id').isUUID()],
  validate,
  ctrl.remove
);

module.exports = router;