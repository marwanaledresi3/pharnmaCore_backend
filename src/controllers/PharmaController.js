// controllers/PharmaController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/pharma/pharmaSafetyService');

function canViewPatientData(user) {
  return (user.roles || []).includes('Owner') ||
    (user.permissions || []).includes('pharma.patient.view');
}

function redactPatientData(data) {
  if (!data) return data;
  const result = { ...data, patient: undefined };
  if (result.result) result.result = { ...result.result, patient: undefined };
  return result;
}

const check = asyncHandler(async (req, res) => {
  let data = await service.check(req.user.company_id, req.user.id, req.body);
  if (!canViewPatientData(req.user)) data = redactPatientData(data);
  res.json({ success: true, data });
});
const ingest = asyncHandler(async (req, res) => {
  const data = await service.ingest(req.user.company_id, req.user.id, {
    globalProductId: req.body?.global_product_id || null,
    minSimilarity: req.body?.min_similarity ?? 0.45,
  });
  res.json({ success: true, data });
});
const listRules = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.listRules(req.user.company_id, req.query) });
});
const listChecks = asyncHandler(async (req, res) => {
  let data = await service.listChecks(req.user.company_id, req.query);
  if (!canViewPatientData(req.user)) data = data.map(redactPatientData);
  res.json({ success: true, data });
});
const listUnresolved = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.listUnresolved(req.user.company_id, req.query) });
});
const resolveUnresolved = asyncHandler(async (req, res) => {
  const data = await service.resolveUnresolved(req.user.company_id, req.user.id, req.params.id, req.body);
  res.json({ success: true, data });
});
const searchIngredients = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.searchIngredients(req.user.company_id, req.query.q) });
});

const getPatientProfile = asyncHandler(async (req, res) => {
  const data = await service.getPatientProfile(
    req.user.company_id, req.user.id, req.params.customerId
  );
  res.json({ success: true, data });
});
const savePatientProfile = asyncHandler(async (req, res) => {
  const data = await service.savePatientProfile(
    req.user.company_id, req.user.id, req.params.customerId, req.body
  );
  res.json({ success: true, data });
});
const listPrescriptions = asyncHandler(async (req, res) => {
  const data = await service.listPrescriptions(
    req.user.company_id, req.user.id, req.query.customer_id, req.query.status || 'active'
  );
  res.json({ success: true, data });
});
const createPrescription = asyncHandler(async (req, res) => {
  const data = await service.createPrescription(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});
const cancelPrescription = asyncHandler(async (req, res) => {
  const data = await service.cancelPrescription(
    req.user.company_id, req.user.id, req.params.id
  );
  res.json({ success: true, data });
});

module.exports = {
  check, ingest, listRules, listChecks, listUnresolved, resolveUnresolved, searchIngredients,
  getPatientProfile, savePatientProfile, listPrescriptions, createPrescription, cancelPrescription,
};