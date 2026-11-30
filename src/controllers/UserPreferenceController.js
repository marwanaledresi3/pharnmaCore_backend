// controllers/UserPreferenceController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/userPreferenceService');

const getMine = asyncHandler(async (req, res) => {
  const data = await service.getMyPreferences(req.user.id);
  res.json({ success: true, data });
});

const updateMine = asyncHandler(async (req, res) => {
  const data = await service.upsertMyPreferences(req.user.id, req.body);
  res.json({ success: true, data });
});

module.exports = { getMine, updateMine };