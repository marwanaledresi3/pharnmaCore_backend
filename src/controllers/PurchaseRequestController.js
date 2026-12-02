// controllers/PurchaseRequestController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/purchaseRequest');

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
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body.reason || null
  );
  res.json({ success: true, data });
});

const cancel = asyncHandler(async (req, res) => {
  const data = await service.cancel(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const convertToRfq = asyncHandler(async (req, res) => {
  const data = await service.convertToRfq(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

module.exports = { list, getOne, create, update, submit, reject, cancel, convertToRfq };