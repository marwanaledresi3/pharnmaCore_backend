// routes/executiveReportRoutes.js
const router = require('express').Router();
const { query } = require('express-validator');
const ctrl = require('../controllers/ExecutiveReportController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const { requireModule } = require('../middlewares/moduleMiddleware');
const validate = require('../middlewares/validateMiddleware');

router.use(authenticate, requireCompany);

router.get('/executive-kpi', ctrl.executiveKpi);

router.get(
  '/trial-balance',
  authorize('reports.financial.view'),
  [
    query('from_date').optional().isISO8601(),
    query('to_date').optional().isISO8601(),
    query('cost_center_id').optional().isUUID(),
  ],
  validate,
  ctrl.trialBalance
);

router.get(
  '/income-statement',
  authorize('reports.financial.view'),
  [
    query('from_date').optional().isISO8601(),
    query('to_date').optional().isISO8601(),
    query('cost_center_id').optional().isUUID(),
  ],
  validate,
  ctrl.incomeStatement
);

router.get(
  '/aging',
  authorize('reports.aging.view'),
  [
    query('party_type').optional().isIn(['customer', 'supplier']),
    query('as_of_date').optional().isISO8601(),
  ],
  validate,
  ctrl.aging
);

router.get(
  '/cost-centers-pnl',
  requireModule('cost_centers'),
  authorize('reports.cost_centers.view'),
  ctrl.costCentersPnl
);

router.get(
  '/inventory-valuation',
  requireModule('inventory'),
  authorize('reports.inventory.view'),
  [
    query('warehouse_id').optional().isUUID(),
    query('expiring_within_days').optional().isInt({ min: 0 }),
  ],
  validate,
  ctrl.inventoryValuation
);

router.get(
  '/manufacturing-variance',
  requireModule('manufacturing'),
  authorize('reports.manufacturing.view'),
  [
    query('product_id').optional().isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
  ],
  validate,
  ctrl.manufacturingVariance
);

router.get(
  '/projects-profitability',
  requireModule('projects_contracting'),
  authorize('reports.projects.view'),
  ctrl.projectsProfitability
);

router.get(
  '/services-profitability',
  requireModule('services'),
  authorize('reports.services.view'),
  ctrl.servicesProfitability
);

module.exports = router;