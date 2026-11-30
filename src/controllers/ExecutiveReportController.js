// controllers/ExecutiveReportController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/executiveReportService');

const executiveKpi = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getExecutiveKpis(req.user.company_id) });
});

const trialBalance = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getTrialBalance(req.user.company_id, req.query) });
});

const incomeStatement = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getIncomeStatement(req.user.company_id, req.query) });
});

const aging = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getAgingReport(req.user.company_id, req.query) });
});

const costCentersPnl = asyncHandler(async (req, res) => {
  const { center_type, is_active } = req.query;
  res.json({
    success: true,
    data: await service.getCostCentersPnl(req.user.company_id, {
      center_type,
      is_active: is_active === undefined ? undefined : is_active === 'true',
    }),
  });
});

const inventoryValuation = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getInventoryValuation(req.user.company_id, req.query) });
});

const manufacturingVariance = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getManufacturingCostVariance(req.user.company_id, req.query) });
});

const projectsProfitability = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getProjectsProfitability(req.user.company_id, req.query) });
});

const servicesProfitability = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getServicesProfitability(req.user.company_id, req.query) });
});

module.exports = {
  executiveKpi,
  trialBalance,
  incomeStatement,
  aging,
  costCentersPnl,
  inventoryValuation,
  manufacturingVariance,
  projectsProfitability,
  servicesProfitability,
};