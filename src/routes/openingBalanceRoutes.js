// routes/openingBalanceRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/OpeningBalanceController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany);

router.get(
  '/',
  authorize('opening_balances.view'),
  [
    query('status').optional().isIn(['draft', 'posted']),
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
  authorize('opening_balances.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.post(
  '/',
  authorize('opening_balances.create'),
  [
    body('opening_date').isISO8601(),
    body('description').optional({ nullable: true }).isString(),
    body('auto_balance_account_id').optional({ nullable: true }).isUUID(),
    body('idempotency_key').optional({ nullable: true }).isString().isLength({ max: 100 }),

    body('cash_registers').optional().isArray(),
    body('cash_registers.*.cash_register_id').isUUID(),
    body('cash_registers.*.amount').isFloat({ gt: 0 }),
    body('cash_registers.*.exchange_rate').optional().isFloat({ gt: 0 }),
    body('cash_registers.*.cost_center_id').optional({ nullable: true }).isUUID(),

    body('bank_accounts').optional().isArray(),
    body('bank_accounts.*.bank_account_id').isUUID(),
    body('bank_accounts.*.amount').isFloat({ gt: 0 }),
    body('bank_accounts.*.exchange_rate').optional().isFloat({ gt: 0 }),
    body('bank_accounts.*.cost_center_id').optional({ nullable: true }).isUUID(),

    body('inventory').optional().isArray(),
    body('inventory.*.warehouse_id').isUUID(),
    body('inventory.*.product_id').isUUID(),
    body('inventory.*.unit_id').optional({ nullable: true }).isUUID(),
    body('inventory.*.quantity').isFloat({ gt: 0 }),
    body('inventory.*.unit_cost').isFloat({ min: 0 }),
    body('inventory.*.batch_number').optional({ nullable: true }).isString(),
    body('inventory.*.expiry_date').optional({ nullable: true }).isISO8601(),
    body('inventory.*.cost_center_id').optional({ nullable: true }).isUUID(),

    body('customers').optional().isArray(),
    body('customers.*.customer_id').isUUID(),
    body('customers.*.amount').isFloat({ gt: 0 }),
    body('customers.*.currency_id').optional({ nullable: true }).isUUID(),
    body('customers.*.exchange_rate').optional().isFloat({ gt: 0 }),
    body('customers.*.due_date').optional({ nullable: true }).isISO8601(),
    body('customers.*.cost_center_id').optional({ nullable: true }).isUUID(),

    body('suppliers').optional().isArray(),
    body('suppliers.*.supplier_id').isUUID(),
    body('suppliers.*.amount').isFloat({ gt: 0 }),
    body('suppliers.*.currency_id').optional({ nullable: true }).isUUID(),
    body('suppliers.*.exchange_rate').optional().isFloat({ gt: 0 }),
    body('suppliers.*.due_date').optional({ nullable: true }).isISO8601(),
    body('suppliers.*.cost_center_id').optional({ nullable: true }).isUUID(),

    body('other_lines').optional().isArray(),
    body('other_lines.*.account_id').isUUID(),
    body('other_lines.*.debit').optional().isFloat({ min: 0 }),
    body('other_lines.*.credit').optional().isFloat({ min: 0 }),
    body('other_lines.*.cost_center_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.post
);

module.exports = router;