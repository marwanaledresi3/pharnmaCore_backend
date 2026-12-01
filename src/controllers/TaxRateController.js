// controllers/TaxRateController.js
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const TaxRate = require('../models/TaxRate');

// ═══════════════════════════════════════════════════════════════════════════
// List / Get
// ═══════════════════════════════════════════════════════════════════════════

const list = asyncHandler(async (req, res) => {
  const includeInactive = req.query.include_inactive === 'true';
  const data = await TaxRate.list(req.user.company_id, { includeInactive });
  res.json({ success: true, data });
});

const getDefault = asyncHandler(async (req, res) => {
  const data = await TaxRate.findDefault(req.user.company_id);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await TaxRate.findById(req.user.company_id, req.params.id);
  if (!data) throw new ApiError(404, 'Tax rate not found');
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════════════════
// Create / Update / Delete
// ═══════════════════════════════════════════════════════════════════════════

const create = asyncHandler(async (req, res) => {
  const data = await TaxRate.create(req.user.company_id, req.body);
  res.status(201).json({ success: true, data });
});

const update = asyncHandler(async (req, res) => {
  const data = await TaxRate.update(req.user.company_id, req.params.id, req.body);
  if (!data) throw new ApiError(404, 'Tax rate not found or no fields to update');
  res.json({ success: true, data });
});

const remove = asyncHandler(async (req, res) => {
  const data = await TaxRate.deactivate(req.user.company_id, req.params.id);
  if (!data) throw new ApiError(404, 'Tax rate not found');
  res.json({ success: true, data, message: 'Tax rate deactivated' });
});

module.exports = {
  list,
  getDefault,
  getOne,
  create,
  update,
  remove,
};