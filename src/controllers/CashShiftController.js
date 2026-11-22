// controllers/CashShiftController.js
const asyncHandler = require('../utils/asyncHandler');
const cashShiftService = require('../services/treasury/cashShiftService');

const listAuthorizedRegisters = asyncHandler(async (req, res) => {
  const data = await cashShiftService.listAuthorizedRegisters(
    req.user.company_id,
    req.user.id
  );
  res.json({ success: true, data });
});

const assignUsers = asyncHandler(async (req, res) => {
  const data = await cashShiftService.assignUsers(
    req.user.company_id,
    req.user.id,
    req.params.cashRegisterId,
    req.body.users
  );
  res.json({ success: true, data });
});

const list = asyncHandler(async (req, res) => {
  const data = await cashShiftService.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await cashShiftService.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const getActiveForRegister = asyncHandler(async (req, res) => {
  const data = await cashShiftService.getActiveForRegister(
    req.user.company_id,
    req.params.cashRegisterId
  );
  res.json({ success: true, data });
});

const openShift = asyncHandler(async (req, res) => {
  const data = await cashShiftService.openShift(
    req.user.company_id,
    req.user.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

const closeShift = asyncHandler(async (req, res) => {
  const data = await cashShiftService.closeShift(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.json({ success: true, data });
});

const approveClose = asyncHandler(async (req, res) => {
  const data = await cashShiftService.approveClose(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.json({ success: true, data });
});

module.exports = {
  listAuthorizedRegisters,
  assignUsers,
  list,
  getOne,
  getActiveForRegister,
  openShift,
  closeShift,
  approveClose,
};