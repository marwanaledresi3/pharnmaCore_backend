// routes/treasuryReportRoutes.js
const router = require('express').Router();
const ctrl = require('../controllers/TreasuryReportController');
const { authenticate, requireCompany, authorize } = require('../middlewares/authMiddleware');
const validate = require('../middlewares/validateMiddleware');
const { query } = require('express-validator');

router.use(authenticate, requireCompany);

router.get(
  '/dashboard',
  authorize('financial_reports.view'),
  ctrl.getDashboard
);

router.get(
  '/liquidity',
  authorize('financial_reports.view'),
  ctrl.getLiquidity
);

router.get(
  '/shift-variances',
  authorize('financial_reports.view'),
  [
    query('cash_register_id').optional().isUUID(),
    query('date_from').optional().isISO8601(),
    query('date_to').optional().isISO8601(),
  ],
  validate,
  ctrl.getShiftVariances
);

module.exports = router;