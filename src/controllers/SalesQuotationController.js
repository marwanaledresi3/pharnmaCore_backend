// controllers/SalesQuotationController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/salesQuotation');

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

const update = asyncHandler(async (req, res) => {
  const data = await service.update(req.user.company_id, req.user.id, req.params.id, req.body);
  res.json({ success: true, data });
});

const submit = asyncHandler(async (req, res) => {
  const data = await service.submit(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const reject = asyncHandler(async (req, res) => {
  const data = await service.reject(
    req.user.company_id, req.user.id, req.params.id,
    req.body.reason || null
  );
  res.json({ success: true, data });
});

const send = asyncHandler(async (req, res) => {
  const data = await service.send(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const accept = asyncHandler(async (req, res) => {
  const data = await service.accept(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const convertToSo = asyncHandler(async (req, res) => {
  const data = await service.convertToSo(
    req.user.company_id, req.user.id, req.params.id, req.body
  );
  res.status(201).json({ success: true, data });
});

const expire = asyncHandler(async (req, res) => {
  const data = await service.expire(req.user.company_id, req.user.id, req.params.id);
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
  update,
  submit,
  reject,
  send,
  accept,
  convertToSo,
  expire,
  cancel,
};