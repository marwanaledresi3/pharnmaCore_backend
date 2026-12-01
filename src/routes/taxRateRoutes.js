// routes/taxRateRoutes.js
const router = require('express').Router();
const { body, param, query } = require('express-validator');

const ctrl = require('../controllers/TaxRateController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany);

// ═══════════════════════════════════════════════════════════════════════════
// قواعد التحقق
// ═══════════════════════════════════════════════════════════════════════════

const createRules = [
  body('name').isString().trim().notEmpty().isLength({ max: 200 }),
  body('rate').isFloat({ min: 0, max: 100 }),
  body('is_default').optional().isBoolean(),
  body('is_active').optional().isBoolean(),
];

const updateRules = [
  param('id').isUUID(),
  body('name').optional().isString().trim().notEmpty().isLength({ max: 200 }),
  body('rate').optional().isFloat({ min: 0, max: 100 }),
  body('is_default').optional().isBoolean(),
  body('is_active').optional().isBoolean(),
];

// ═══════════════════════════════════════════════════════════════════════════
// Routes
// ═══════════════════════════════════════════════════════════════════════════

/**
 * GET /tax-rates
 * ?include_inactive=true
 */
router.get(
  '/',
  authorize('tax_rates.view'),
  [query('include_inactive').optional().isIn(['true', 'false'])],
  validate,
  ctrl.list
);

/**
 * GET /tax-rates/default
 */
router.get('/default', authorize('tax_rates.view'), ctrl.getDefault);

/**
 * GET /tax-rates/:id
 */
router.get(
  '/:id',
  authorize('tax_rates.view'),
  [param('id').isUUID()],
  validate,
  ctrl.getOne
);

/**
 * POST /tax-rates
 */
router.post(
  '/',
  authorize('tax_rates.create'),
  createRules,
  validate,
  ctrl.create
);

/**
 * PUT /tax-rates/:id
 */
router.put(
  '/:id',
  authorize('tax_rates.update'),
  updateRules,
  validate,
  ctrl.update
);

/**
 * DELETE /tax-rates/:id
 */
router.delete(
  '/:id',
  authorize('tax_rates.delete'),
  [param('id').isUUID()],
  validate,
  ctrl.remove
);

module.exports = router;