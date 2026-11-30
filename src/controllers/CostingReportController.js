// controllers/CostingReportController.js
const asyncHandler = require('../utils/asyncHandler');
const costingReportService = require('../services/costingReportService');

const trialBalance = asyncHandler(async (req, res) => {
  const data = await costingReportService.trialBalance(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const incomeStatement = asyncHandler(async (req, res) => {
  const data = await costingReportService.incomeStatement(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const agingReport = asyncHandler(async (req, res) => {
  const data = await costingReportService.agingReport(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const costCentersPnl = asyncHandler(async (req, res) => {
  const data = await costingReportService.costCentersPnl(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const manufacturingVariance = asyncHandler(async (req, res) => {
  const data = await costingReportService.manufacturingVariance(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const projectsSummary = asyncHandler(async (req, res) => {
  const data = await costingReportService.projectsSummary(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const serviceContractsProfitability = asyncHandler(async (req, res) => {
  const data = await costingReportService.serviceContractsProfitability(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const inventoryValuation = asyncHandler(async (req, res) => {
  const data = await costingReportService.inventoryValuation(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const executiveKpi = asyncHandler(async (req, res) => {
  const data = await costingReportService.executiveKpi(req.user.company_id);
  res.json({ success: true, data });
});

module.exports = {
  trialBalance,
  incomeStatement,
  agingReport,
  costCentersPnl,
  manufacturingVariance,
  projectsSummary,
  serviceContractsProfitability,
  inventoryValuation,
  executiveKpi,
};