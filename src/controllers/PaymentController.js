// controllers/PaymentController.js
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const Payment = require('../models/Payment');
const service = require('../services/paymentService');

const list = asyncHandler(async (req, res) => {
  const data = await Payment.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const p = await Payment.findById(null, req.user.company_id, req.params.id);
  if (!p) throw new ApiError(404, 'السند غير موجود');
  res.json({ success: true, data: p });
});

const create = asyncHandler(async (req, res) => {
  const body = {
    ...req.body,
    user_branch_id: req.user.branch_id || null,
  };

  if (!body.invoice_id) {
    if (!body.description || !String(body.description).trim()) {
      throw new ApiError(400, 'البيان مطلوب');
    }
    if (!body.payment_type) {
      throw new ApiError(400, 'payment_type is required for manual payments');
    }
    if (body.payment_type === 'receive' && !body.customer_id && !body.counter_account_id) {
      throw new ApiError(400, 'customer_id or counter_account_id is required');
    }
    if (body.payment_type === 'pay' && !body.supplier_id && !body.counter_account_id) {
      throw new ApiError(400, 'supplier_id or counter_account_id is required');
    }

    const result = await service.createManualPayment(req.user.company_id, req.user.id, body);
    return res.status(201).json({ success: true, data: result });
  }

  if (body.payment_type === 'pay') {
    const result = await service.createForPurchaseInvoice(req.user.company_id, req.user.id, body);
    return res.status(201).json({ success: true, data: result });
  }

  const result = await service.createForInvoice(req.user.company_id, req.user.id, body);
  res.status(201).json({ success: true, data: result });
});

const submit = asyncHandler(async (req, res) => {
  const data = await service.submit(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const approve = asyncHandler(async (req, res) => {
  const data = await service.approve(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const reject = asyncHandler(async (req, res) => {
  const data = await service.reject(req.user.company_id, req.user.id, req.params.id, req.body?.reason);
  res.json({ success: true, data });
});

const confirm = asyncHandler(async (req, res) => {
  const data = await service.confirm(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const cancel = asyncHandler(async (req, res) => {
  const data = await service.cancel(req.user.company_id, req.user.id, req.params.id, req.body?.reason);
  res.json({ success: true, data });
});

const remove = asyncHandler(async (req, res) => {
  const result = await service.remove(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data: result });
});

const refundToCustomer = asyncHandler(async (req, res) => {
  const result = await service.refundToCustomer(
    req.user.company_id,
    req.user.id,
    { ...req.body, user_branch_id: req.user.branch_id || null }
  );
  res.status(201).json({ success: true, data: result });
});

const applyCredit = asyncHandler(async (req, res) => {
  const result = await service.applyCreditToInvoice(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data: result });
});

module.exports = {
  list,
  getOne,
  create,
  submit,
  approve,
  reject,
  confirm,
  cancel,
  remove,
  refundToCustomer,
  applyCredit,
};