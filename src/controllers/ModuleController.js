// controllers/ModuleController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/moduleService');

const listIndustries = asyncHandler(async (req, res) => {
  const data = await service.listIndustries();
  res.json({ success: true, data });
});

const getIndustryPresets = asyncHandler(async (req, res) => {
  const data = await service.getIndustryPresets(req.params.id);
  res.json({ success: true, data });
});

const listCatalog = asyncHandler(async (req, res) => {
  const data = await service.listCatalog();
  res.json({ success: true, data });
});

const getMyModules = asyncHandler(async (req, res) => {
  const data = await service.getMyEnabledModules(req.user.company_id);
  res.json({ success: true, data });
});

const getCompanyState = asyncHandler(async (req, res) => {
  const data = await service.getCompanyModulesState(req.user.company_id);
  res.json({ success: true, data });
});

const enableModule = asyncHandler(async (req, res) => {
  const data = await service.enableModule(
    req.user.company_id,
    req.user.id,
    req.params.code,
    req.body
  );
  res.json({ success: true, data });
});

const disableModule = asyncHandler(async (req, res) => {
  const data = await service.disableModule(
    req.user.company_id,
    req.user.id,
    req.params.code
  );
  res.json({ success: true, data });
});

const updateModuleConfig = asyncHandler(async (req, res) => {
  const data = await service.updateModuleConfig(
    req.user.company_id,
    req.user.id,
    req.params.code,
    req.body.config
  );
  res.json({ success: true, data });
});

const setCompanyIndustries = asyncHandler(async (req, res) => {
  const data = await service.setCompanyIndustries(
    req.user.company_id,
    req.user.id,
    req.body
  );
  res.json({ success: true, data });
});

const applyPresets = asyncHandler(async (req, res) => {
  const data = await service.applyIndustryPresets(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

module.exports = {
  listIndustries,
  getIndustryPresets,
  listCatalog,
  getMyModules,
  getCompanyState,
  enableModule,
  disableModule,
  updateModuleConfig,
  setCompanyIndustries,
  applyPresets,
};