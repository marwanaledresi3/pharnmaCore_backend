// controllers/ProjectMaterialController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/projects/siteMaterialService');

const list = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.list(req.user.company_id, req.query) });
});

const getOne = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getById(req.user.company_id, req.params.id) });
});

const create = asyncHandler(async (req, res) => {
  const data = await service.create(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const post = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.post(req.user.company_id, req.user.id, req.params.id) });
});

const cancel = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.cancel(req.user.company_id, req.user.id, req.params.id) });
});

module.exports = { list, getOne, create, post, cancel };