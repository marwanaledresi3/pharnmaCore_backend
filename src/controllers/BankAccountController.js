// controllers/BankAccountController.js
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const bankAccountService = require('../services/treasury/bankAccountService');

const list = asyncHandler(async (req, res) => {
  const data = await bankAccountService.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await bankAccountService.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const data = await bankAccountService.create(
    req.user.company_id,
    req.user.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

const update = asyncHandler(async (req, res) => {
  const data = await bankAccountService.update(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.json({ success: true, data });
});

const deactivate = asyncHandler(async (req, res) => {
  const data = await bankAccountService.deactivate(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

const getStatement = asyncHandler(async (req, res) => {
  const { date_from, date_to } = req.query;
  if (date_from && date_to && String(date_from) > String(date_to)) {
    throw new ApiError(400, 'تاريخ البداية يجب أن يكون قبل أو يساوي تاريخ النهاية');
  }

  const data = await bankAccountService.getStatement(
    req.user.company_id,
    req.params.id,
    { date_from, date_to }
  );
  res.json({ success: true, data });
});

module.exports = {
  list,
  getOne,
  create,
  update,
  deactivate,
  getStatement,
};