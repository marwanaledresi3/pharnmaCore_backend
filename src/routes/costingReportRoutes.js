// routes/costingReportRoutes.js
const router = require('express').Router();
const { query } = require('express-validator');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const ctrl = require('../controllers/CostingReportController');
const { requireModule } = require('../middlewares/moduleMiddleware');
router.use(authenticate, requireCompany, requireModule('cost_centers'));

router.get(
  '/trial-balance',
  authorize('reports.financial.view'),
  [
    query('date_from').isISO8601(),
    query('date_to').isISO8601(),
    query('cost_center_id').optional({ nullable: true }).isUUID(),
  ],
  validate,
  ctrl.trialBalance
);

router.get(
  '/income-statement',
  authorize('reports.financial.view'),
  [
    query('date_from').isISO8601(),
    query('date_to').isISO8601(),
    query('cost_center_id').optional({ nullable: true }).isUUID(),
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
  ctrl.agingReport
);

router.get('/executive-kpi', authorize('reports.financial.view'), ctrl.executiveKpi);

router.get(
  '/cost-centers-pnl',
  
  authorize('reports.cost_centers.view'),
  ctrl.costCentersPnl
);

router.get(
  '/inventory-valuation',
  requireModule('inventory'),
  authorize('reports.inventory.view'),
  ctrl.inventoryValuation
);

router.get(
  '/manufacturing-variance',
  requireModule('manufacturing'),
  authorize('reports.manufacturing.view'),
  ctrl.manufacturingVariance
);

router.get(
  '/projects-summary',
  requireModule('projects_contracting'),
  authorize('reports.projects.view'),
  ctrl.projectsSummary
);

router.get(
  '/service-contracts-profitability',
  requireModule('services'),
  authorize('reports.services.view'),
  ctrl.serviceContractsProfitability
);

module.exports = router;