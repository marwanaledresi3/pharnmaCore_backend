// routes/approvalRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/ApprovalController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');
const { VALID_DOCUMENT_TYPES } = require('../models/ApprovalWorkflow');

router.use(authenticate, requireCompany);

const REQ_STATUSES = ['pending', 'approved', 'rejected', 'returned_for_edit', 'cancelled'];

// ── لوحة المتابعة وصندوق الوارد ───────────────────────────────────────
router.get('/dashboard', authorize('approvals.view'), ctrl.getDashboard);

router.get(
  '/inbox',
  authorize('approvals.view'),
  [
    query('document_type').optional().isIn(VALID_DOCUMENT_TYPES),
    query('only_overdue').optional().isBoolean(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.getInbox
);

// ── التفويض ────────────────────────────────────────────────────────────
router.get(
  '/delegations',
  authorize('approvals.view'),
  [
    query('delegator_user_id').optional().isUUID(),
    query('delegate_user_id').optional().isUUID(),
    query('is_active').optional().isBoolean(),
    query('active_now').optional().isBoolean(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.listDelegations
);

router.post(
  '/delegations',
  authorize('approvals.delegate'),
  [
    body('delegate_user_id').isUUID(),
    body('delegator_user_id').optional().isUUID(),
    body('document_type').optional({ nullable: true }).isIn(VALID_DOCUMENT_TYPES),
    body('valid_from').isISO8601(),
    body('valid_to').isISO8601(),
    body('reason').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.createDelegation
);

router.post(
  '/delegations/:id/deactivate',
  authorize('approvals.delegate'),
  [param('id').isUUID()],
  validate,
  ctrl.deactivateDelegation
);

// ── الطلبات الإدارية الخاصة ────────────────────────────────────────────
router.get(
  '/custom-requests',
  authorize('approvals.view'),
  [
    query('status').optional().isIn(['draft', 'pending_approval', 'approved', 'rejected', 'returned_for_edit', 'cancelled']),
    query('category').optional().isString(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.listCustomRequests
);

router.post(
  '/custom-requests',
  authorize('approvals.request'),
  [
    body('title').isString().trim().notEmpty().isLength({ max: 255 }),
    body('category').optional().isString().trim().isLength({ max: 80 }),
    body('description').optional({ nullable: true }).isString(),
    body('amount').optional().isFloat({ min: 0 }),
    body('currency_id').optional({ nullable: true }).isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('department_id').optional({ nullable: true }).isUUID(),
    body('attachment_url').optional({ nullable: true }).isString(),
    body('submit_now').optional().isBoolean(),
  ],
  validate,
  ctrl.createCustomRequest
);

router.post(
  '/custom-requests/:id/submit',
  authorize('approvals.request'),
  [param('id').isUUID()],
  validate,
  ctrl.submitCustomRequest
);

// ── طلبات الموافقة المركزية ────────────────────────────────────────────
router.post(
  '/requests/submit',
  authorize('approvals.request'),
  [
    body('document_type').isIn(VALID_DOCUMENT_TYPES),
    body('entity_table').isString().trim().notEmpty(),
    body('entity_id').isUUID(),
    body('title').isString().trim().notEmpty().isLength({ max: 255 }),
    body('document_number').optional({ nullable: true }).isString().isLength({ max: 100 }),
    body('amount').optional().isFloat({ min: 0 }),
    body('currency_id').optional({ nullable: true }).isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('department_id').optional({ nullable: true }).isUUID(),
    body('comment').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.submitRequest
);

router.get(
  '/requests',
  authorize('approvals.view'),
  [
    query('document_type').optional().isIn(VALID_DOCUMENT_TYPES),
    query('status').optional().isIn(REQ_STATUSES),
    query('requested_by').optional().isUUID(),
    query('entity_table').optional().isString(),
    query('entity_id').optional().isUUID(),
    query('search').optional().isString().trim(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.listRequests
);

router.get(
  '/requests/:id',
  authorize('approvals.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getRequestById
);

router.post(
  '/requests/:id/decide',
  authorize('approvals.decide'),
  [
    param('id').isUUID(),
    body('decision').isIn(['approve', 'reject', 'return_for_edit']),
    body('step_id').optional({ nullable: true }).isUUID(),
    body('comment').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.decideRequest
);

router.post(
  '/requests/:id/cancel',
  authorize('approvals.cancel'),
  [
    param('id').isUUID(),
    body('comment').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.cancelRequest
);

module.exports = router;