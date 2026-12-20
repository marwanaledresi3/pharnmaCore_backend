const asyncHandler = require('../utils/asyncHandler');
const goodsReceiptService = require('../services/goodsReceiptService');

const list = asyncHandler(async (req, res) => {
  const data = await goodsReceiptService.listReceipts(
    req.user.company_id,
    req.query
  );
  res.json({ success: true, data });
});

const getById = asyncHandler(async (req, res) => {
  const data = await goodsReceiptService.getReceiptById(
    req.user.company_id,
    req.params.id
  );
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const data = await goodsReceiptService.createReceipt(
    req.user.company_id,
    req.user.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

const confirm = asyncHandler(async (req, res) => {
  const data = await goodsReceiptService.confirmReceipt(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

const cancel = asyncHandler(async (req, res) => {
  const data = await goodsReceiptService.cancelReceipt(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body.reason || null
  );
  res.json({ success: true, data });
});

module.exports = {
  list,
  getById,
  create,
  confirm,
  cancel,
  returnGoods: goodsReceiptService.returnGoods,
};
