// controllers/PaymentGroupController.js
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const PaymentGroup = require('../models/PaymentGroup');
const service = require('../services/paymentGroup');

const list = asyncHandler(async (req, res) => {
  const data = await PaymentGroup.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await service.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const result = await service.create(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data: result });
});

const confirm = asyncHandler(async (req, res) => {
  const result = await service.confirm(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data: result });
});

const cancel = asyncHandler(async (req, res) => {
  const result = await service.cancel(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body?.reason
  );
  res.json({ success: true, data: result });
});

module.exports = {
  list,
  getOne,
  create,
  confirm,
  cancel,
};
