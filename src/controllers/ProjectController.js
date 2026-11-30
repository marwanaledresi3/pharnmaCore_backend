// controllers/ProjectController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/projects/projectService');

const list = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.list(req.user.company_id, req.query) });
});

const getOne = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getById(req.user.company_id, req.params.id) });
});

const getFinancialSummary = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getFinancialSummary(req.user.company_id, req.query) });
});

const create = asyncHandler(async (req, res) => {
  const data = await service.create(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const update = asyncHandler(async (req, res) => {
  const data = await service.update(req.user.company_id, req.user.id, req.params.id, req.body);
  res.json({ success: true, data });
});

const activate = asyncHandler(async (req, res) => {
  const data = await service.activate(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const addPhase = asyncHandler(async (req, res) => {
  const data = await service.addPhase(req.user.company_id, req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, data });
});

const updatePhase = asyncHandler(async (req, res) => {
  const data = await service.updatePhase(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.params.phaseId,
    req.body
  );
  res.json({ success: true, data });
});

const deletePhase = asyncHandler(async (req, res) => {
  const data = await service.deletePhase(
    req.user.company_id,
    req.params.id,
    req.params.phaseId,
    req.user.id
  );
  res.json({ success: true, data });
});

const listBoq = asyncHandler(async (req, res) => {
  const data = await service.listBoq(req.user.company_id, req.params.id, req.query);
  res.json({ success: true, data });
});

const addBoqItem = asyncHandler(async (req, res) => {
  const data = await service.addBoqItem(req.user.company_id, req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, data });
});

const updateBoqItem = asyncHandler(async (req, res) => {
  const data = await service.updateBoqItem(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.params.itemId,
    req.body
  );
  res.json({ success: true, data });
});

const deleteBoqItem = asyncHandler(async (req, res) => {
  const data = await service.deleteBoqItem(
    req.user.company_id,
    req.params.id,
    req.params.itemId,
    req.user.id
  );
  res.json({ success: true, data });
});

const createVariationOrder = asyncHandler(async (req, res) => {
  const data = await service.createVariationOrder(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

const submitVariationOrder = asyncHandler(async (req, res) => {
  const data = await service.submitVariationOrder(
    req.user.company_id,
    req.user.id,
    req.params.voId
  );
  res.json({ success: true, data });
});

const approveVariationOrder = asyncHandler(async (req, res) => {
  const data = await service.approveVariationOrder(
    req.user.company_id,
    req.user.id,
    req.params.voId
  );
  res.json({ success: true, data });
});

const addProgressLog = asyncHandler(async (req, res) => {
  const data = await service.addProgressLog(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

module.exports = {
  list,
  getOne,
  getFinancialSummary,
  create,
  update,
  activate,
  addPhase,
  updatePhase,
  deletePhase,
  listBoq,
  addBoqItem,
  updateBoqItem,
  deleteBoqItem,
  createVariationOrder,
  submitVariationOrder,
  approveVariationOrder,
  addProgressLog,
};