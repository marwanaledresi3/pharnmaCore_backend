// controllers/RfqController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/rfq');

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

const send = asyncHandler(async (req, res) => {
  const data = await service.send(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const cancel = asyncHandler(async (req, res) => {
  const data = await service.cancel(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

// ─── Quotes ───
const listQuotes = asyncHandler(async (req, res) => {
  const data = await service.listQuotes(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const getQuote = asyncHandler(async (req, res) => {
  const data = await service.getQuoteById(req.user.company_id, req.params.quoteId);
  res.json({ success: true, data });
});

const addQuote = asyncHandler(async (req, res) => {
  const data = await service.addQuote(req.user.company_id, req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, data });
});

const updateQuote = asyncHandler(async (req, res) => {
  const data = await service.updateQuote(req.user.company_id, req.user.id, req.params.quoteId, req.body);
  res.json({ success: true, data });
});

const evaluate = asyncHandler(async (req, res) => {
  const data = await service.evaluate(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const award = asyncHandler(async (req, res) => {
  const data = await service.award(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.params.quoteId,
    req.body
  );
  res.json({ success: true, data });
});

module.exports = {
  list,
  getOne,
  create,
  update,
  send,
  cancel,
  listQuotes,
  getQuote,
  addQuote,
  updateQuote,
  evaluate,
  award,
};