// controllers/TimesheetController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/fieldServices/timesheetService');

const listEntries = asyncHandler(async (req, res) => {
  const filters = {
    ...req.query,
    ...(req.params.workOrderId ? { work_order_id: req.params.workOrderId } : {}),
  };
  const data = await service.listEntries(req.user.company_id, filters);
  res.json({ success: true, data });
});

const getEntryById = asyncHandler(async (req, res) => {
  const timesheetId = req.params.timesheetId || req.params.id;
  const data = await service.getEntryById(req.user.company_id, timesheetId);
  res.json({ success: true, data });
});

const getSummary = asyncHandler(async (req, res) => {
  const filters = {
    ...req.query,
    ...(req.params.workOrderId ? { work_order_id: req.params.workOrderId } : {}),
  };
  const data = await service.getSummary(req.user.company_id, filters);
  res.json({ success: true, data });
});

const logHours = asyncHandler(async (req, res) => {
  const workOrderId = req.params.workOrderId || req.params.id || req.body?.work_order_id;
  const canAutoApprove = Array.isArray(req.user?.permissions)
    ? req.user.permissions.includes('services.timesheets.approve')
    : Boolean(req.user?.can_approve_timesheets);

  const payload = {
    ...req.body,
    auto_approve: Boolean(req.body?.auto_approve) && canAutoApprove,
  };

  const data = await service.logHours(req.user.company_id, req.user.id, workOrderId, payload);
  res.status(201).json({ success: true, data });
});

const updateEntry = asyncHandler(async (req, res) => {
  const timesheetId = req.params.timesheetId || req.params.id;
  const data = await service.updateEntry(
    req.user.company_id,
    req.user.id,
    timesheetId,
    req.body
  );
  res.json({ success: true, data });
});

const decide = asyncHandler(async (req, res) => {
  const timesheetId = req.params.timesheetId || req.params.id || req.body?.timesheet_id;
  const decision = req.body?.decision || req.body?.status;
  const data = await service.decide(req.user.company_id, req.user.id, timesheetId, decision);
  res.json({ success: true, data });
});

const removeDraft = asyncHandler(async (req, res) => {
  const timesheetId = req.params.timesheetId || req.params.id;
  const data = await service.removeDraft(req.user.company_id, req.user.id, timesheetId);
  res.json({ success: true, data });
});

module.exports = {
  listEntries,
  getEntryById,
  getSummary,
  logHours,
  updateEntry,
  decide,
  removeDraft,
};