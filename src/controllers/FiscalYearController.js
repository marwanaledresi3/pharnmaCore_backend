// controllers/FiscalYearController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/fiscalYearService');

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

// ═══════════════════════════════════════════════════════════════
// إنشاء
// ═══════════════════════════════════════════════════════════════
const create = asyncHandler(async (req, res) => {
  // createYear توجّه تلقائياً:
  // - إذا body فيه { year: 2026 } فقط → createFiscalYear (DB function)
  // - وإلا → createCustomFiscalYear (كائن كامل)
  const data = await service.createYear(
    req.user.company_id,
    req.user.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// تحديث
// ═══════════════════════════════════════════════════════════════
const update = asyncHandler(async (req, res) => {
  const data = await service.updateFiscalYear(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// فترات
// ═══════════════════════════════════════════════════════════════
const addPeriods = asyncHandler(async (req, res) => {
  const periods = Array.isArray(req.body?.periods) ? req.body.periods : req.body;
  const data = await service.addPeriods(
    req.user.company_id,
    req.user.id,
    req.params.id,
    periods
  );
  res.status(201).json({ success: true, data });
});


const generatePeriods = asyncHandler(async (req, res) => {
  const result = await service.generatePeriods(
    req.company_id,
    req.user.id,
    req.params.id
  );

  res.status(201).json({
    success: true,
    message: 'تم توليد الفترات المحاسبية بنجاح',
    data: result,
  });
});

const setPeriodStatus = asyncHandler(async (req, res) => {
  const nextStatus = req.body?.status;
  const data = await service.setPeriodStatus(
    req.user.company_id,
    req.user.id,
    req.params.periodId,
    nextStatus
  );
  res.json({ success: true, data });
});

const setPeriodLockState = asyncHandler(async (req, res) => {
  const targetStatus = req.body?.status;
  const data = await service.setPeriodLockState(
    req.user.company_id,
    req.user.id,
    req.params.periodId,
    targetStatus
  );
  res.json({ success: true, data });
});

const closePeriod = asyncHandler(async (req, res) => {
  const data = await service.closePeriod(
    req.user.company_id,
    req.user.id,
    req.params.periodId
  );
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// سنة
// ═══════════════════════════════════════════════════════════════
const closeYear = asyncHandler(async (req, res) => {
  // نسخة "كاملة" مع قيد الإقفال
  const retainedEarningsAccountId = req.body?.retained_earnings_account_id || null;
  const data = await service.closeFiscalYear(
    req.user.company_id,
    req.user.id,
    req.params.id,
    retainedEarningsAccountId
  );
  res.json({ success: true, data });
});

const closeYearSimple = asyncHandler(async (req, res) => {
  // نسخة مبسطة (بدون قيد إقفال) — للحالات الخاصة
  const data = await service.closeYear(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

const reopenYear = asyncHandler(async (req, res) => {
  const data = await service.reopenFiscalYear(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// حذف
// ═══════════════════════════════════════════════════════════════
const remove = asyncHandler(async (req, res) => {
  const data = await service.removeFiscalYear(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

module.exports = {
  list,
  getOne,
  create,
  update,
  addPeriods,
  generatePeriods,
  setPeriodStatus,
  setPeriodLockState,
  closePeriod,
  closeYear,
  closeYearSimple,
  reopenYear,
  remove,
};