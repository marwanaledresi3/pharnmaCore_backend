// controllers/SubcontractorController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/projects/subcontractorService');

const listSubcontractors = asyncHandler(async (req, res) => {
  const { is_active, search } = req.query;
  const data = await service.listSubcontractors(req.user.company_id, {
    is_active: is_active === undefined ? undefined : is_active === 'true',
    search,
  });
  res.json({ success: true, data });
});

const createSubcontractor = asyncHandler(async (req, res) => {
  const data = await service.createSubcontractor(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const updateSubcontractor = asyncHandler(async (req, res) => {
  const data = await service.updateSubcontractor(req.user.company_id, req.user.id, req.params.id, req.body);
  res.json({ success: true, data });
});

const listContracts = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.listContracts(req.user.company_id, req.query) });
});

const createContract = asyncHandler(async (req, res) => {
  const data = await service.createContract(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const activateContract = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.activateContract(req.user.company_id, req.user.id, req.params.id) });
});

const submitContract = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.submitContract(req.user.company_id, req.user.id, req.params.id) });
});

const listBills = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.listBills(req.user.company_id, req.query) });
});

const getBill = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.getBillById(req.user.company_id, req.params.id) });
});

const createBill = asyncHandler(async (req, res) => {
  const data = await service.createBill(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const submitBill = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.submitBill(req.user.company_id, req.user.id, req.params.id) });
});

const postBill = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await service.postBill(req.user.company_id, req.user.id, req.params.id) });
});

module.exports = {
  listSubcontractors,
  createSubcontractor,
  updateSubcontractor,
  listContracts,
  createContract,
  activateContract,
  submitContract,
  listBills,
  getBill,
  createBill,
  submitBill,
  postBill,
};