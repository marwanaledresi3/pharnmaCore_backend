// controllers/ApprovalWorkflowController.js
const asyncHandler = require('../utils/asyncHandler');
const workflowService = require('../services/approvals/approvalWorkflowService');

const list = asyncHandler(async (req, res) => {
  const data = await workflowService.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await workflowService.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const data = await workflowService.create(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const update = asyncHandler(async (req, res) => {
  const data = await workflowService.update(req.user.company_id, req.user.id, req.params.id, req.body);
  res.json({ success: true, data });
});

const remove = asyncHandler(async (req, res) => {
  const data = await workflowService.remove(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

module.exports = { list, getOne, create, update, remove };