// controllers/BomController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/manufacturing/bomService');

const list = asyncHandler(async (req, res) => {
  const { product_id, status, bom_type, is_active, is_default, search, page, limit } = req.query;
  const data = await service.list(req.user.company_id, {
    product_id,
    status,
    bom_type,
    is_active: is_active === undefined ? undefined : is_active === 'true',
    is_default: is_default === undefined ? undefined : is_default === 'true',
    search,
    page,
    limit,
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

const submit = asyncHandler(async (req, res) => {
  const data = await service.submit(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const activate = asyncHandler(async (req, res) => {
  const data = await service.activate(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const archive = asyncHandler(async (req, res) => {
  const data = await service.archive(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const setDefault = asyncHandler(async (req, res) => {
  const data = await service.setDefault(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const remove = asyncHandler(async (req, res) => {
  const data = await service.remove(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

module.exports = {
  list,
  getOne,
  create,
  update,
  submit,
  activate,
  archive,
  setDefault,
  remove,
};