// services/openingBalance/index.js
const OpeningBalance = require('../../models/OpeningBalance');
const ApiError = require('../../errors/ApiError');
const post = require('./post');

async function list(companyId, filters) {
  return OpeningBalance.list(companyId, filters);
}

async function getById(companyId, id) {
  const entry = await OpeningBalance.findById(companyId, id);
  if (!entry) throw new ApiError(404, 'قيد الرصيد الافتتاحي غير موجود');
  return entry;
}

module.exports = {
  list,
  getById,
  post,
};