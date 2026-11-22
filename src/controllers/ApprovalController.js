// controllers/ApprovalController.js
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const ApprovalRequest = require('../models/ApprovalRequest');
const approvalEngine = require('../services/approvals/approvalEngineService');
const delegationService = require('../services/approvals/approvalDelegationService');
const customRequestService = require('../services/approvals/customRequestService');

const getDashboard = asyncHandler(async (req, res) => {
  const data = await ApprovalRequest.getDashboardStats(req.user.company_id, req.user.id);
  res.json({ success: true, data });
});

const getInbox = asyncHandler(async (req, res) => {
  const data = await ApprovalRequest.listInboxForUser(req.user.company_id, req.user.id, req.query);
  res.json({ success: true, data });
});

const listRequests = asyncHandler(async (req, res) => {
  const data = await ApprovalRequest.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getRequestById = asyncHandler(async (req, res) => {
  const data = await ApprovalRequest.findById(null, req.user.company_id, req.params.id);
  if (!data) throw new ApiError(404, 'طلب الموافقة غير موجود');
  res.json({ success: true, data });
});

const submitRequest = asyncHandler(async (req, res) => {
  const data = await approvalEngine.submitDocument(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const decideRequest = asyncHandler(async (req, res) => {
  const isOwner = (req.user.roles || []).includes('Owner');
  const data = await approvalEngine.decide(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body,
    isOwner
  );
  res.json({ success: true, data });
});

const cancelRequest = asyncHandler(async (req, res) => {
  const isOwner = (req.user.roles || []).includes('Owner');
  const data = await approvalEngine.cancel(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body?.comment || null,
    isOwner
  );
  res.json({ success: true, data });
});

// ── التفويض ────────────────────────────────────────────────────────────
const listDelegations = asyncHandler(async (req, res) => {
  const data = await delegationService.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const createDelegation = asyncHandler(async (req, res) => {
  const data = await delegationService.create(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const deactivateDelegation = asyncHandler(async (req, res) => {
  const isOwner = (req.user.roles || []).includes('Owner');
  const data = await delegationService.deactivate(req.user.company_id, req.user.id, req.params.id, isOwner);
  res.json({ success: true, data });
});

// ── الطلبات الإدارية الخاصة ────────────────────────────────────────────
const listCustomRequests = asyncHandler(async (req, res) => {
  const data = await customRequestService.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const createCustomRequest = asyncHandler(async (req, res) => {
  const data = await customRequestService.create(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const submitCustomRequest = asyncHandler(async (req, res) => {
  const data = await customRequestService.submit(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

module.exports = {
  getDashboard,
  getInbox,
  listRequests,
  getRequestById,
  submitRequest,
  decideRequest,
  cancelRequest,
  listDelegations,
  createDelegation,
  deactivateDelegation,
  listCustomRequests,
  createCustomRequest,
  submitCustomRequest,
};