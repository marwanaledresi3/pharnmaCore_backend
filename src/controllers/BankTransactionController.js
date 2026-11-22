// controllers/BankTransactionController.js
const asyncHandler = require('../utils/asyncHandler');
const bankTransactionService = require('../services/treasury/bankTransactionService');

const list = asyncHandler(async (req, res) => {
  const data = await bankTransactionService.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await bankTransactionService.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const data = await bankTransactionService.create(
    req.user.company_id,
    req.user.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

const post = asyncHandler(async (req, res) => {
  const data = await bankTransactionService.post(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

const cancel = asyncHandler(async (req, res) => {
  const data = await bankTransactionService.cancel(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body?.reason || null
  );
  res.json({ success: true, data });
});

module.exports = { list, getOne, create, post, cancel };