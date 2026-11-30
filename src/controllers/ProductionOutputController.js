// controllers/ProductionOutputController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/manufacturing/productionOutputService');

const list = asyncHandler(async (req, res) => {
  const data = await service.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await service.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const payload = {
    ...req.body,
    ...(req.params.orderId ? { production_order_id: req.params.orderId } : {}),
  };
  const data = await service.create(req.user.company_id, req.user.id, payload);
  res.status(201).json({ success: true, data });
});

const update = asyncHandler(async (req, res) => {
  const data = await service.update(req.user.company_id, req.params.id, req.user.id, req.body);
  res.json({ success: true, data });
});

const updateQcStatus = asyncHandler(async (req, res) => {
  const data = await service.updateQcStatus(
    req.user.company_id,
    req.params.id,
    req.user.id,
    req.body || {}
  );
  res.json({ success: true, data });
});

const post = asyncHandler(async (req, res) => {
  const requirePassedQc = Boolean(req.body?.require_passed_qc);
  const data = await service.post(req.user.company_id, req.params.id, req.user.id, {
    requirePassedQc,
  });
  res.json({ success: true, data });
});

const cancel = asyncHandler(async (req, res) => {
  const data = await service.cancel(req.user.company_id, req.params.id, req.user.id, req.body || {});
  res.json({ success: true, data });
});

const removeDraft = asyncHandler(async (req, res) => {
  const data = await service.removeDraft(req.user.company_id, req.params.id, req.user.id);
  res.json({ success: true, data });
});

module.exports = {
  list,
  getOne,
  create,
  update,
  updateQcStatus,
  post,
  cancel,
  removeDraft,
};