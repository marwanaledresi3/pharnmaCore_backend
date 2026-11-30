// controllers/WorkOrderController.js
const asyncHandler = require('../utils/asyncHandler');
const service = require('../services/workOrderService'); // ← المسار الموحّد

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
// سير العمل (Workflow)
// ═══════════════════════════════════════════════════════════════
const submit = asyncHandler(async (req, res) => {
  const data = await service.submit(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, data });
});

const transitionStatus = asyncHandler(async (req, res) => {
  const targetStatus = req.body?.status || req.params.status;

  // نُزيل status من extra لتجنّب الالتباس (الخدمة تتجاهله أصلاً، لكن للوضوح)
  const { status, ...extra } = req.body || {};

  const data = await service.transitionStatus(
    req.user.company_id,
    req.user.id,
    req.params.id,
    targetStatus,
    extra
  );
  res.json({ success: true, data });
});

// alias للتوافق
const updateStatus = transitionStatus;

// اختصارات لانتقالات شائعة
const start = asyncHandler(async (req, res) => {
  const { status, ...extra } = req.body || {};
  const data = await service.transitionStatus(
    req.user.company_id,
    req.user.id,
    req.params.id,
    'in_progress',
    extra
  );
  res.json({ success: true, data });
});

const complete = asyncHandler(async (req, res) => {
  const { status, ...extra } = req.body || {};
  const data = await service.transitionStatus(
    req.user.company_id,
    req.user.id,
    req.params.id,
    'completed',
    extra
  );
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// الفوترة
// ═══════════════════════════════════════════════════════════════
const invoiceWorkOrder = asyncHandler(async (req, res) => {
  const data = await service.invoiceWorkOrder(
    req.user.company_id,
    req.user.id,
    req.params.id
  );
  res.json({ success: true, data });
});

const invoice = invoiceWorkOrder; // alias

// ═══════════════════════════════════════════════════════════════
// Timesheets
// ═══════════════════════════════════════════════════════════════
const addTimesheet = asyncHandler(async (req, res) => {
  const canAutoApprove = Array.isArray(req.user?.permissions)
    ? req.user.permissions.includes('services.timesheets.approve')
    : Boolean(req.user?.can_approve_timesheets);

  const data = await service.addTimesheet(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body,
    canAutoApprove
  );
  res.status(201).json({ success: true, data });
});

const decideTimesheet = asyncHandler(async (req, res) => {
  const timesheetId = req.params.timesheetId || req.body?.timesheet_id;
  const decision = req.body?.decision || req.body?.status;

  if (!timesheetId) {
    return res.status(400).json({ success: false, message: 'معرّف سجل الساعات مطلوب' });
  }
  if (!['approved', 'rejected'].includes(decision)) {
    return res
      .status(400)
      .json({ success: false, message: 'القرار يجب أن يكون approved أو rejected' });
  }

  const data = await service.decideTimesheet(
    req.user.company_id,
    req.user.id,
    timesheetId,
    decision
  );
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// المواد / قطع الغيار
// ═══════════════════════════════════════════════════════════════
const addMaterial = asyncHandler(async (req, res) => {
  const data = await service.addMaterial(
    req.user.company_id,
    req.user.id,
    req.params.id,
    req.body
  );
  res.status(201).json({ success: true, data });
});

const issueMaterial = asyncHandler(async (req, res) => {
  const materialId = req.params.materialId || req.body?.material_id;

  if (!materialId) {
    return res.status(400).json({ success: false, message: 'معرّف بند المادة مطلوب' });
  }

  const data = await service.issueMaterial(
    req.user.company_id,
    req.user.id,
    materialId
  );
  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════
// التصدير
// ═══════════════════════════════════════════════════════════════
module.exports = {
  list,
  getOne,
  create,
  update,
  submit,
  transitionStatus,
  updateStatus,
  start,
  complete,
  invoiceWorkOrder,
  invoice,
  addTimesheet,
  decideTimesheet,
  addMaterial,
  issueMaterial,
};