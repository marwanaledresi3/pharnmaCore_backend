// services/salesQuotation/index.js
const SalesQuotation = require('../../models/SalesQuotation');
const ApiError = require('../../errors/ApiError');
const create = require('./create');
const update = require('./update');
const submit = require('./submit');
const reject = require('./reject');
const send = require('./send');
const accept = require('./accept');
const convertToSo = require('./convertToSo');
const expireModule = require('./expire');
const cancel = require('./cancel');

async function list(companyId, filters) {
  return SalesQuotation.list(companyId, filters);
}

async function getById(companyId, id) {
  const sq = await SalesQuotation.findById(companyId, id);
  if (!sq) throw new ApiError(404, 'عرض السعر غير موجود');
  return sq;
}

module.exports = {
  list,
  getById,
  create,
  update,
  submit,
  reject,
  send,
  accept,
  convertToSo,
  expire: expireModule.expire,
  expireAllExpired: expireModule.expireAllExpired,
  cancel,
};