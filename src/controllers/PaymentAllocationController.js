// controllers/PaymentAllocationController.js
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const PaymentAllocation = require('../models/PaymentAllocation');
const service = require('../services/paymentAllocation');

const listByPayment = asyncHandler(async (req, res) => {
  const rows = await PaymentAllocation.findByPaymentId(
    null,
    req.user.company_id,
    req.params.paymentId,
    { status: req.query.status }
  );
  res.json({ success: true, data: rows });
});

const listByInvoice = asyncHandler(async (req, res) => {
  const rows = await PaymentAllocation.findByInvoiceId(
    null,
    req.user.company_id,
    req.params.invoiceId,
    { status: req.query.status }
  );
  res.json({ success: true, data: rows });
});

const allocate = asyncHandler(async (req, res) => {
  const result = await service.allocate(req.user.company_id, req.user.id, {
    payment_id: req.body.payment_id,
    invoice_id: req.body.invoice_id,
    amount: req.body.amount,
    notes: req.body.notes,
  });
  res.status(201).json({ success: true, data: result });
});

const autoAllocate = asyncHandler(async (req, res) => {
  const result = await service.autoAllocate(
    req.user.company_id,
    req.user.id,
    req.params.paymentId
  );
  res.json({ success: true, data: result });
});

const reverse = asyncHandler(async (req, res) => {
  const result = await service.reverse(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body?.reason
  );
  res.json({ success: true, data: result });
});

module.exports = {
  listByPayment,
  listByInvoice,
  allocate,
  autoAllocate,
  reverse,
};
