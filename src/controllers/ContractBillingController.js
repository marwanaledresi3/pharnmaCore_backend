// controllers/ContractBillingController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/fieldServices/contractBillingService');

const listSchedules = asyncHandler(async (req, res) => {
  const filters = {
    ...req.query,
    ...(req.params.contractId ? { contract_id: req.params.contractId } : {}),
  };
  const data = await service.listSchedules(req.user.company_id, filters);
  res.json({ success: true, data });
});

const getSummary = asyncHandler(async (req, res) => {
  const contractId = req.params.contractId || req.query.contract_id || null;
  const data = await service.getScheduleSummary(req.user.company_id, contractId);
  res.json({ success: true, data });
});

const listDueSchedules = asyncHandler(async (req, res) => {
  const asOfDate = req.query.as_of_date || req.query.due_before || null;
  const data = await service.listDueSchedules(req.user.company_id, asOfDate);
  res.json({ success: true, data });
});

const generateSchedule = asyncHandler(async (req, res) => {
  const contractId = req.params.contractId || req.params.id || req.body?.contract_id;
  const data = await service.generateSchedule(req.user.company_id, req.user.id, contractId);
  res.status(201).json({ success: true, data });
});

const postBilling = asyncHandler(async (req, res) => {
  const scheduleId = req.params.scheduleId || req.params.id || req.body?.schedule_id;
  const data = await service.postBilling(req.user.company_id, req.user.id, scheduleId);
  res.json({ success: true, data });
});

const skipInstallment = asyncHandler(async (req, res) => {
  const scheduleId = req.params.scheduleId || req.params.id || req.body?.schedule_id;
  const data = await service.skipInstallment(
    req.user.company_id,
    req.user.id,
    scheduleId,
    req.body?.notes ?? null
  );
  res.json({ success: true, data });
});

const unskipInstallment = asyncHandler(async (req, res) => {
  const scheduleId = req.params.scheduleId || req.params.id || req.body?.schedule_id;
  const data = await service.unskipInstallment(
    req.user.company_id,
    req.user.id,
    scheduleId,
    req.body?.notes ?? null
  );
  res.json({ success: true, data });
});

module.exports = {
  listSchedules,
  getSummary,
  listDueSchedules,
  generateSchedule,
  postBilling,
  skipInstallment,
  unskipInstallment,
};