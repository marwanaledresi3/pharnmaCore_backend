// controllers/ServiceContractController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/serviceContractService'); // ← المسار الموحّد

// ═══════════════════════════════════════════════════════════════
// قراءة
// ═══════════════════════════════════════════════════════════════
const list = asyncHandler(async (req, res) => {
  const data = await service.list(req.user.company_id, req.query);
  res.json({ success: true, data });
});

const getOne = asyncHandler(async (req, res) => {
  const data = await service.getById(req.user.company_id, req.params.id);
  res.json({ success: true, data });
});

const profitability = asyncHandler(async (req, res) => {
  const filters = {
    ...req.query,
    ...(req.params.id ? { contract_id: req.params.id } : {}),
  };
  const data = await service.getProfitability(req.user.company_id, filters);
  res.json({ success: true, data });
});

const dueBillings = asyncHandler(async (req, res) => {
  const filters = {
    ...req.query,
    ...(req.params.id ? { contract_id: req.params.id } : {}),
  };
  const data = await service.listDueBillings(req.user.company_id, filters);
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// إنشاء / تحديث
// ═══════════════════════════════════════════════════════════════
const create = asyncHandler(async (req, res) => {
  const data = await service.create(req.user.company_id, req.user.id, req.body);
  res.status(201).json({ success: true, data });
});

const update = asyncHandler(async (req, res) => {
  const data = await service.update(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// سير العمل
// ═══════════════════════════════════════════════════════════════
const submit = asyncHandler(async (req, res) => {
  const data = await service.submit(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const activate = asyncHandler(async (req, res) => {
  const data = await service.activate(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const changeStatus = asyncHandler(async (req, res) => {
  const targetStatus = req.body?.status || req.params.status;
  const data = await service.changeStatus(
    req.user.company_id,
    req.user.id,
    req.params.id,
    targetStatus,
    req.body?.notes
  );
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// جدولة الفوترة
// ═══════════════════════════════════════════════════════════════
const generateSchedule = asyncHandler(async (req, res) => {
  const data = await service.generateSchedule(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

const postScheduleBilling = asyncHandler(async (req, res) => {
  const scheduleId = req.params.scheduleId || req.body?.schedule_id;

  if (!scheduleId) {
    return res
      .status(400)
      .json({ success: false, message: 'معرّف القسط المجدول (scheduleId) مطلوب' });
  }

  const data = await service.postScheduleBilling(
    req.user.company_id,
    req.user.id,
    scheduleId
  );
  res.json({ success: true, data });
});

const skipSchedule = asyncHandler(async (req, res) => {
  const scheduleId = req.params.scheduleId || req.body?.schedule_id;

  if (!scheduleId) {
    return res
      .status(400)
      .json({ success: false, message: 'معرّف القسط المجدول (scheduleId) مطلوب' });
  }

  const data = await service.skipSchedule(
    req.user.company_id,
    req.user.id,
    scheduleId
  );
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// التصدير
// ═══════════════════════════════════════════════════════════════
module.exports = {
  list,
  getOne,
  profitability,
  dueBillings,
  create,
  update,
  submit,
  activate,
  changeStatus,
  generateSchedule,
  postScheduleBilling,
  skipSchedule,
};