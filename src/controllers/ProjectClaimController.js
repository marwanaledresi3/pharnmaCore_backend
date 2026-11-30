// controllers/ProjectClaimController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/projects/claimService');

const list = asyncHandler(async (req, res) => {
  const data = await service.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await service.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const data = await service.create(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const submit = asyncHandler(async (req, res) => {
  const data = await service.submit(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const post = asyncHandler(async (req, res) => {
  const data = await service.post(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const cancel = asyncHandler(async (req, res) => {
  const data = await service.cancel(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

module.exports = {
  list,
  getOne,
  create,
  submit,
  post,
  cancel,
};