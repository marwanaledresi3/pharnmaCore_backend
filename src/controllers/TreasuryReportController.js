// controllers/TreasuryReportController.js
const asyncHandler = require('../utils/asyncHandler');
const treasuryReportService = require('../services/treasury/treasuryReportService');

const getDashboard = asyncHandler(async (req, res) => {
  const data = await treasuryReportService.getDashboardSummary(req.user.company_id);
  res.json({ success: true, data });
});

const getLiquidity = asyncHandler(async (req, res) => {
  const data = await treasuryReportService.getLiquidityReport(req.user.company_id);
  res.json({ success: true, data });
});

const getShiftVariances = asyncHandler(async (req, res) => {
  const data = await treasuryReportService.getShiftVariancesReport(
    req.user.company_id,
    req.query
  );
  res.json({ success: true, data });
});

module.exports = {
  getDashboard,
  getLiquidity,
  getShiftVariances,
};