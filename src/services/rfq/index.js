// services/rfq/index.js
const Rfq = require('../../models/Rfq');
const RfqQuote = require('../../models/RfqQuote');
const ApiError = require('../../errors/ApiError');
const create = require('./create');
const update = require('./update');
const send = require('./send');
const addQuote = require('./addQuote');
const updateQuote = require('./updateQuote');
const evaluate = require('./evaluate');
const award = require('./award');
const cancel = require('./cancel');

async function list(companyId, filters) {
  return Rfq.list(companyId, filters);
}

async function getById(companyId, id) {
  const rfq = await Rfq.findById(companyId, id);
  if (!rfq) throw new ApiError(404, 'RFQ غير موجود');
  return rfq;
}

async function getQuoteById(companyId, quoteId) {
  const q = await RfqQuote.findById(companyId, quoteId);
  if (!q) throw new ApiError(404, 'عرض المورد غير موجود');
  return q;
}

async function listQuotes(companyId, rfqId) {
  const rfq = await Rfq.findById(companyId, rfqId);
  if (!rfq) throw new ApiError(404, 'RFQ غير موجود');
  return RfqQuote.listByRfq(companyId, rfqId);
}

module.exports = {
  list,
  getById,
  getQuoteById,
  listQuotes,
  create,
  update,
  send,
  addQuote,
  updateQuote,
  evaluate,
  award,
  cancel,
};