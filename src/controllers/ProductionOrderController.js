// controllers/ProductionOrderController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/manufacturing/productionOrderService');

const list = asyncHandler(async (req, res) => {
  const data = await service.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await service.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const create = asyncHandler(async (req, res) => {
  const data = await service.create(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const update = asyncHandler(async (req, res) => {
  const data = await service.update(req.user.company_id, req.user.id, req.params.id, req.body);
  res.json({ success: true, data });
});

const populateMaterials = asyncHandler(async (req, res) => {
  const data = await service.populateMaterials(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const submit = asyncHandler(async (req, res) => {
  const data = await service.submit(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const approve = asyncHandler(async (req, res) => {
  const data = await service.approve(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const release = asyncHandler(async (req, res) => {
  const data = await service.release(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const close = asyncHandler(async (req, res) => {
  const data = await service.close(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const cancel = asyncHandler(async (req, res) => {
  const data = await service.cancel(req.user.company_id, req.user.id, req.params.id, req.body.reason);
  res.json({ success: true, data });
});

const createConsumption = asyncHandler(async (req, res) => {
  const data = await service.createConsumption(req.user.company_id, req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, data });
});

const postConsumption = asyncHandler(async (req, res) => {
  const data = await service.postConsumption(req.user.company_id, req.user.id, req.params.consumptionId);
  res.json({ success: true, data });
});

const cancelConsumption = asyncHandler(async (req, res) => {
  const data = await service.cancelConsumption(req.user.company_id, req.user.id, req.params.consumptionId);
  res.json({ success: true, data });
});

const createLaborOverheadLog = asyncHandler(async (req, res) => {
  const data = await service.createLaborOverheadLog(req.user.company_id, req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, data });
});

const postLaborOverheadLog = asyncHandler(async (req, res) => {
  const data = await service.postLaborOverheadLog(req.user.company_id, req.user.id, req.params.logId);
  res.json({ success: true, data });
});

const cancelLaborOverheadLog = asyncHandler(async (req, res) => {
  const data = await service.cancelLaborOverheadLog(req.user.company_id, req.user.id, req.params.logId);
  res.json({ success: true, data });
});

const createOutput = asyncHandler(async (req, res) => {
  const data = await service.createOutput(req.user.company_id, req.user.id, req.params.id, req.body);
  res.status(201).json({ success: true, data });
});

const postOutput = asyncHandler(async (req, res) => {
  const data = await service.postOutput(req.user.company_id, req.user.id, req.params.outputId);
  res.json({ success: true, data });
});

const cancelOutput = asyncHandler(async (req, res) => {
  const data = await service.cancelOutput(req.user.company_id, req.user.id, req.params.outputId);
  res.json({ success: true, data });
});

const summary = asyncHandler(async (req, res) => {
  const data = await service.getManufacturingSummary(req.user.company_id, req.query);
  res.json({ success: true, data });
});

module.exports = {
  list,
  getOne,
  create,
  update,
  populateMaterials,
  submit,
  approve,
  release,
  close,
  cancel,
  createConsumption,
  postConsumption,
  cancelConsumption,
  createLaborOverheadLog,
  postLaborOverheadLog,
  cancelLaborOverheadLog,
  createOutput,
  postOutput,
  cancelOutput,
  summary,
};