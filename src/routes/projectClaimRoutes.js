// routes/projectClaimRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/ProjectClaimController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany, requireModule('projects_contracting'));

router.get(
  '/',
  authorize('projects.view'),
  [
    query('project_id').optional().isUUID(),
    query('customer_id').optional().isUUID(),
    query('status').optional().isIn(['draft', 'pending_approval', 'approved', 'returned_for_edit', 'rejected', 'posted', 'cancelled']),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get('/:id', authorize('projects.view'), [param('id').isUUID()], validate, ctrl.getOne);

router.post(
  '/',
  authorize('projects.claims.manage'),
  [
    body('project_id').isUUID(),
    body('claim_type').optional().isIn(['interim', 'final']),
    body('claim_date').optional().isISO8601(),
    body('tax_rate').optional().isFloat({ min: 0, max: 100 }),
    body('advance_deduction').optional({ nullable: true }).isFloat({ min: 0 }),
    body('retention_amount').optional({ nullable: true }).isFloat({ min: 0 }),
    body('other_deductions').optional().isFloat({ min: 0 }),
    body('items').isArray({ min: 1 }),
    body('items.*.current_quantity').isFloat({ gt: 0 }),
    body('items.*.boq_item_id').optional({ nullable: true }).isUUID(),
    body('items.*.unit_price').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.create
);

router.post('/:id/submit', authorize('projects.claims.manage'), [param('id').isUUID()], validate, ctrl.submit);
router.post('/:id/post', authorize('projects.claims.post'), [param('id').isUUID()], validate, ctrl.post);
router.post('/:id/cancel', authorize('projects.claims.manage'), [param('id').isUUID()], validate, ctrl.cancel);

module.exports = router;