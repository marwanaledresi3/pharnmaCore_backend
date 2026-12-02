// services/purchaseRequest/index.js
const PurchaseRequest = require('../../models/PurchaseRequest');
const ApiError = require('../../errors/ApiError');
const create = require('./create');
const update = require('./update');
const submit = require('./submit');
const reject = require('./reject');
const cancel = require('./cancel');
const convertToRfq = require('./convertToRfq');

async function list(companyId, filters) {
  return PurchaseRequest.list(companyId, filters);
}

async function getById(companyId, id) {
  const pr = await PurchaseRequest.findById(companyId, id);
  if (!pr) throw new ApiError(404, 'طلب الشراء غير موجود');
  return pr;
}

module.exports = {
  list,
  getById,
  create,
  update,
  submit,
  reject,
  cancel,
  convertToRfq,
};