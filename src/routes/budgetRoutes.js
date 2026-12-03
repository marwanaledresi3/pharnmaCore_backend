// routes/budgetRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/BudgetController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');
const Budget = require('../models/Budget');
const BudgetItem = require('../models/BudgetItem');

router.use(authenticate, requireCompany, requireModule('budgeting'));

router.get(
  '/',
  authorize('budgeting.view'),
  [
    query('status').optional().isIn(Budget.VALID_BUDGET_STATUSES),
    query('budget_type').optional().isIn(Budget.VALID_BUDGET_TYPES),
    query('fiscal_year_id').optional().isUUID(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get(
  '/:id',
  authorize('budgeting.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.post(
  '/',
  authorize('budgeting.manage'),
  [
    body('name').isString().trim().notEmpty().isLength({ max: 200 }),
    body('fiscal_year_id').isUUID(),
    body('start_date').isISO8601(),
    body('end_date').isISO8601(),
    body('budget_type').optional().isIn(Budget.VALID_BUDGET_TYPES),
    body('total_budget').optional().isFloat({ min: 0 }),
    body('currency_id').optional().isUUID(),
    body('items').optional().isArray(),
  ],
  validate,
  ctrl.create
);

router.patch(
  '/:id',
  authorize('budgeting.manage'),
  [
    param('id').isUUID(),
    body('name').optional().isString().trim().notEmpty(),
    body('budget_type').optional().isIn(Budget.VALID_BUDGET_TYPES),
    body('total_budget').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.update
);

router.delete(
  '/:id',
  authorize('budgeting.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.remove
);

router.post(
  '/:id/submit',
  authorize('budgeting.manage'),
  [param('id').isUUID()],
  validate,
  ctrl.submit
);

// ═══════════════════════════════════════════════════════════════
// Items
// ═══════════════════════════════════════════════════════════════
router.post(
  '/:id/items',
  authorize('budgeting.manage'),
  [
    param('id').isUUID(),
    body('item_name').isString().trim().notEmpty().isLength({ max: 200 }),
    body('account_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('item_type').optional().isIn(BudgetItem.VALID_ITEM_TYPES),
    body('period_type').optional().isIn(BudgetItem.VALID_PERIOD_TYPES),
    body('budgeted_amount').optional().isFloat({ min: 0 }),
  ],
  validate,
  ctrl.addItem
);

router.delete(
  '/:id/items/:itemId',
  authorize('budgeting.manage'),
  [param('id').isUUID(), param('itemId').isUUID()],
  validate,
  ctrl.removeItem
);

module.exports = router;