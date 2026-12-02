// routes/rfqRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');
const ctrl = require('../controllers/RfqController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany, requireModule('purchasing'));

const RFQ_STATUSES = ['draft', 'sent', 'evaluating', 'awarded', 'closed', 'cancelled'];

// ─── RFQ CRUD ───
router.get(
  '/',
  authorize('rfqs.view'),
  [
    query('status').optional().isIn(RFQ_STATUSES),
    query('purchase_request_id').optional().isUUID(),
    query('project_id').optional().isUUID(),
    query('branch_id').optional().isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
    query('page').optional().isInt({ min: 1 }),
    query('limit').optional().isInt({ min: 1, max: 100 }),
  ],
  validate,
  ctrl.list
);

router.get('/:id', authorize('rfqs.view'), [param('id').isUUID()], validate, ctrl.getOne);

router.post(
  '/',
  authorize('rfqs.create'),
  [
    body('currency_id').isUUID(),
    body('title').isString().notEmpty(),
    body('rfq_date').optional().isISO8601(),
    body('submission_deadline').optional({ nullable: true }).isISO8601(),
    body('purchase_request_id').optional({ nullable: true }).isUUID(),
    body('branch_id').optional({ nullable: true }).isUUID(),
    body('warehouse_id').optional({ nullable: true }).isUUID(),
    body('cost_center_id').optional({ nullable: true }).isUUID(),
    body('project_id').optional({ nullable: true }).isUUID(),
    body('terms').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
    body('items').isArray({ min: 1 }),
    body('items.*.description').isString().notEmpty(),
    body('items.*.quantity').isFloat({ gt: 0 }),
    body('items.*.product_id').optional({ nullable: true }).isUUID(),
    body('items.*.unit_id').optional({ nullable: true }).isUUID(),
    body('items.*.pr_item_id').optional({ nullable: true }).isUUID(),
    body('items.*.conversion_factor').optional().isFloat({ gt: 0 }),
  ],
  validate,
  ctrl.create
);

router.put(
  '/:id',
  authorize('rfqs.update'),
  [
    param('id').isUUID(),
    body('items').optional().isArray(),
  ],
  validate,
  ctrl.update
);

router.post('/:id/send',      authorize('rfqs.send'),      [param('id').isUUID()], validate, ctrl.send);
router.post('/:id/evaluate',  authorize('rfqs.evaluate'),  [param('id').isUUID()], validate, ctrl.evaluate);
router.post('/:id/cancel',    authorize('rfqs.cancel'),    [param('id').isUUID()], validate, ctrl.cancel);

// ─── Quotes ───
router.get('/:id/quotes', authorize('rfqs.view'), [param('id').isUUID()], validate, ctrl.listQuotes);

router.get(
  '/:id/quotes/:quoteId',
  authorize('rfqs.view'),
  [param('id').isUUID(), param('quoteId').isUUID()],
  validate,
  ctrl.getQuote
);

router.post(
  '/:id/quotes',
  authorize('rfqs.quote.manage'),
  [
    param('id').isUUID(),
    body('supplier_id').isUUID(),
    body('currency_id').optional().isUUID(),
    body('exchange_rate').optional().isFloat({ gt: 0 }),
    body('delivery_lead_days').optional().isInt({ min: 0 }),
    body('payment_terms_days').optional().isInt({ min: 0 }),
    body('quote_date').optional().isISO8601(),
    body('valid_until').optional({ nullable: true }).isISO8601(),
    body('supplier_quote_ref').optional({ nullable: true }).isString(),
    body('notes').optional({ nullable: true }).isString(),
    body('items').isArray({ min: 1 }),
    body('items.*.rfq_item_id').isUUID(),
    body('items.*.quantity').isFloat({ gt: 0 }),
    body('items.*.unit_price').isFloat({ min: 0 }),
    body('items.*.discount_rate').optional().isFloat({ min: 0, max: 100 }),
    body('items.*.tax_rate').optional().isFloat({ min: 0, max: 100 }),
  ],
  validate,
  ctrl.addQuote
);

router.put(
  '/:id/quotes/:quoteId',
  authorize('rfqs.quote.manage'),
  [
    param('id').isUUID(),
    param('quoteId').isUUID(),
    body('items').optional().isArray(),
  ],
  validate,
  ctrl.updateQuote
);

router.post(
  '/:id/award/:quoteId',
  authorize('rfqs.award'),
  [
    param('id').isUUID(),
    param('quoteId').isUUID(),
    body('po_prefix').optional().isString(),
  ],
  validate,
  ctrl.award
);

module.exports = router;