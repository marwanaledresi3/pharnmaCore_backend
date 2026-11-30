// controllers/WorkCenterController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/manufacturing/workCenterService');

const list = asyncHandler(async (req, res) => {
  const { work_center_type, is_active, branch_id, search } = req.query;
  const data = await service.list(req.user.company_id, {
    work_center_type,
    is_active: is_active === undefined ? undefined : is_active === 'true',
    branch_id,
    search,
  });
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

const update = asyncHandler(async (req, res) => {
  const data = await service.update(req.user.company_id, req.user.id, req.params.id, req.body);
  res.json({ success: true, data });
});

const remove = asyncHandler(async (req, res) => {
  const data = await service.remove(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

module.exports = { list, getOne, create, update, remove };