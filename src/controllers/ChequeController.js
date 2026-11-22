// controllers/ChequeController.js
const asyncHandler = require('../utils/asyncHandler');
const chequeService = require('../services/treasury/chequeService');

const list = asyncHandler(async (req, res) => {
  const data = await chequeService.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await chequeService.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const data = await chequeService.create(
    req.user.company_id,
    req.user.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

const transition = asyncHandler(async (req, res) => {
  const data = await chequeService.transition(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body.target_status,
    req.body
  );
  res.json({ success: true, data });
});

module.exports = { list, getOne, create, transition };