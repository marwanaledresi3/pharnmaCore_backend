// routes/bankReconciliationRoutes.js
const router = require('express').Router();
const multer = require('multer');
const ctrl = require('../controllers/BankReconciliationController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { body, param, query } = require('express-validator');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10 MB
});

router.use(authenticate, requireCompany);

const REC_STATUSES = ['draft', 'in_progress', 'pending_approval', 'approved', 'cancelled'];
const LINE_STATUSES = ['unmatched', 'partial', 'matched', 'ignored', 'disputed'];

// ── كشوفات البنك المستوردة ──────────────────────────────────────────
router.get(
  '/statements/imports',
  authorize('bank_reconciliation.create'),
  [
    query('bank_account_id').optional().isUUID(),
    query('status').optional().isIn(['uploaded', 'processing', 'completed', 'failed']),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.listImports
);

router.get(
  '/statements/lines',
  authorize('bank_reconciliation.create'),
  [
    query('import_id').optional().isUUID(),
    query('bank_account_id').optional().isUUID(),
    query('match_status').optional().isIn(LINE_STATUSES),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 200 }),
  ],
  validate,
  ctrl.listStatementLines
);

router.post(
  '/statements/import',
  authorize('bank_reconciliation.create'),
  upload.single('file'),
  [
    body('bank_account_id').isUUID(),
    body('period_from').isISO8601(),
    body('period_to').isISO8601(),
    body('opening_balance').optional().isFloat(),
    body('closing_balance').optional().isFloat(),
  ],
  validate,
  ctrl.importStatement
);

// ── جلسات التسوية البنكية ──────────────────────────────────────────
router.get(
  '/',
  authorize('bank_reconciliation.create'),
  [
    query('bank_account_id').optional().isUUID(),
    query('status').optional().isIn(REC_STATUSES),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get(
  '/:id',
  authorize('bank_reconciliation.create'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

router.post(
  '/',
  authorize('bank_reconciliation.create'),
  [
    body('bank_account_id').isUUID(),
    body('period_from').isISO8601(),
    body('period_to').isISO8601(),
    body('statement_closing_balance').isFloat(),
    body('statement_opening_balance').optional().isFloat(),
    body('statement_import_id').optional({ nullable: true }).isUUID(),
    body('notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.create
);

router.post(
  '/:id/auto-match',
  authorize('bank_reconciliation.create'),
  [param('id').isUUID()],
  validate,
  ctrl.autoMatch
);

router.post(
  '/:id/match',
  authorize('bank_reconciliation.create'),
  [
    param('id').isUUID(),
    body('items').isArray({ min: 1 }),
    body('items.*.statement_line_id').optional({ nullable: true }).isUUID(),
    body('items.*.bank_transaction_id').optional({ nullable: true }).isUUID(),
    body('items.*.matched_amount').isFloat({ gt: 0 }),
    body('items.*.match_type').optional().isIn(['exact', 'partial', 'one_to_many', 'many_to_one', 'adjustment']),
    body('items.*.match_status').optional().isIn(['matched', 'disputed', 'ignored']),
    body('items.*.difference_amount').optional().isFloat(),
    body('items.*.notes').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.matchItems
);

router.delete(
  '/:id/items/:itemId',
  authorize('bank_reconciliation.create'),
  [
    param('id').isUUID(),
    param('itemId').isUUID(),
  ],
  validate,
  ctrl.unmatchItem
);

router.post(
  '/:id/approve',
  authorize('bank_reconciliation.confirm'),
  [
    param('id').isUUID(),
    body('exception_reason').optional({ nullable: true }).isString(),
  ],
  validate,
  ctrl.approve
);

module.exports = router;