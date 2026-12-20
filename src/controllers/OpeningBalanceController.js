// controllers/OpeningBalanceController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/openingBalance');

const list = asyncHandler(async (req, res) => {
  const data = await service.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await service.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const post = asyncHandler(async (req, res) => {
  const data = await service.post(req.user.company_id, req.user.id, req.body);
  res.status(resultStatus(data)).json({ success: true, data });
});

function resultStatus(data) {
  return data?.idempotent_replay ? 200 : 201;
}

module.exports = {
  list,
  getOne,
  post,
};