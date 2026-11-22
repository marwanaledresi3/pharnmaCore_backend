// routes/bankAccountRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/BankAccountController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');

router.use(authenticate, requireCompany);

/**
 * @swagger
 * /bank-accounts:
 *   get:
 *     summary: قائمة الحسابات البنكية
 *     tags: [BankAccounts]
 *     security: [{ bearerAuth: [] }]
 */
router.get(
  '/',
  authorize('bank_accounts.view'),
  [
    query('branch_id').optional().isUUID(),
    query('currency_id').optional().isUUID(),
    query('is_active').optional().isBoolean(),
    query('search').optional().isString().trim().isLength({ max: 150 }),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get(
  '/:id',
  authorize('bank_accounts.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.get(
  '/:id/statement',
  authorize('bank_accounts.view'),
  [
    param('id').isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
  ],
  validate,
  ctrl.getStatement
);

router.post(
  '/',
  authorize('bank_accounts.create'),
  [
    body('bank_name').isString().trim().notEmpty().isLength({ max: 150 }),
    body('account_name').isString().trim().notEmpty().isLength({ max: 200 }),
    body('account_number').isString().trim().notEmpty().isLength({ max: 100 }),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('code').optional({ nullable: true }).isString().trim().isLength({ max: 30 }),
    body('iban').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('swift_code').optional({ nullable: true }).isString().trim().isLength({ max: 20 }),
    body('currency_id').optional({ nullable: true }).isUUID(),
    body('account_id').optional({ nullable: true }).isUUID(),
    body('opening_balance').optional().isFloat({ min: 0 }),
    body('opening_balance_date').optional().isISO8601(),
    body('opening_offset_account_id').optional({ nullable: true }).isUUID(),
    body('contact_person').optional({ nullable: true }).isString().isLength({ max: 150 }),
    body('contact_phone').optional({ nullable: true }).isString().isLength({ max: 50 }),
    body('contact_email').optional({ nullable: true }).isEmail(),
    body('is_default').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.create
);

router.put(
  '/:id',
  authorize('bank_accounts.update'),
  [
    param('id').isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('code').optional({ nullable: true }).isString().trim().isLength({ max: 30 }),
    body('bank_name').optional().isString().trim().notEmpty().isLength({ max: 150 }),
    body('account_name').optional().isString().trim().notEmpty().isLength({ max: 200 }),
    body('account_number').optional().isString().trim().notEmpty().isLength({ max: 100 }),
    body('iban').optional({ nullable: true }).isString().trim().isLength({ max: 50 }),
    body('swift_code').optional({ nullable: true }).isString().trim().isLength({ max: 20 }),
    body('contact_person').optional({ nullable: true }).isString().isLength({ max: 150 }),
    body('contact_phone').optional({ nullable: true }).isString().isLength({ max: 50 }),
    body('contact_email').optional({ nullable: true }).isEmail(),
    body('is_default').optional().isBoolean(),
    body('is_active').optional().isBoolean(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.update
);

router.post(
  '/:id/deactivate',
  authorize('bank_accounts.deactivate'),
  [param('id').isUUID()],
  validate,
  ctrl.deactivate
);

module.exports = router;