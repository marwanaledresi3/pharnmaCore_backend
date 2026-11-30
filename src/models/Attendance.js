// controllers/AttendanceController.js — النسخة المصححة
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const service = require('../services/attendanceService');

// ═══════════════════════════════════════════════════════════════════════════
// Helper
// ═══════════════════════════════════════════════════════════════════════════
const isRestricted = (req) => !req.permissions?.includes('attendance.view_all');

const requireEmployeeId = (req) => {
  if (!req.user?.employee_id) {
    throw new ApiError(403, 'هذا الحساب غير مرتبط بموظف — لا يمكن الوصول لسجلات الحضور');
  }
  return req.user.employee_id;
};

// ═══════════════════════════════════════════════════════════════════════════
// GET /attendance
// ═══════════════════════════════════════════════════════════════════════════
const list = asyncHandler(async (req, res) => {
  const { date_from, date_to, status, page = 1, limit = 50 } = req.query;

  let employee_id = req.query.employee_id;
  if (isRestricted(req)) {
    employee_id = requireEmployeeId(req);
  }

  // ✅ الخدمة تفتح withTenantRead بنفسها
  const data = await service.list(req.user.company_id, req.user.id, {
    employee_id,
    date_from,
    date_to,
    status,
    page,
    limit,
  });

  res.json({ success: true, data });
});

// ═══════════════════════════════════════════════════════════════════════════
// GET /attendance/:id
// ═══════════════════════════════════════════════════════════════════════════
const getOne = asyncHandler(async (req, res) => {
  const record = await service.getById(
    req.user.company_id,
    req.user.id,
    req.params.id
  );

  if (isRestricted(req) && record.employee_id !== req.user.employee_id) {
    throw new ApiError(403, 'You can only view your own attendance records');
  }

  res.json({ success: true, data: record });
});

// ═══════════════════════════════════════════════════════════════════════════
// POST /attendance/check-in
// ═══════════════════════════════════════════════════════════════════════════
const checkIn = asyncHandler(async (req, res) => {
  const payload = { ...req.body };
  if (isRestricted(req)) {
    payload.employee_id = requireEmployeeId(req);
  }

  const record = await service.checkIn(req.user.company_id, req.user.id, payload);
  res.status(201).json({ success: true, data: record });
});

// ═══════════════════════════════════════════════════════════════════════════
// POST /attendance/check-out
// ═══════════════════════════════════════════════════════════════════════════
const checkOut = asyncHandler(async (req, res) => {
  const payload = { ...req.body };
  if (isRestricted(req)) {
    payload.employee_id = requireEmployeeId(req);
  }

  const record = await service.checkOut(req.user.company_id, req.user.id, payload);
  res.json({ success: true, data: record });
});

// ═══════════════════════════════════════════════════════════════════════════
// PUT /attendance — upsert يدوي (مدير فقط)
// ═══════════════════════════════════════════════════════════════════════════
const upsert = asyncHandler(async (req, res) => {
  if (isRestricted(req)) {
    throw new ApiError(403, 'You cannot manually upsert attendance records');
  }

  const record = await service.upsert(req.user.company_id, req.user.id, req.body);
  res.json({ success: true, data: record });
});

// ═══════════════════════════════════════════════════════════════════════════
// DELETE /attendance/:id
// ═══════════════════════════════════════════════════════════════════════════
const remove = asyncHandler(async (req, res) => {
  if (isRestricted(req)) {
    throw new ApiError(403, 'You cannot delete attendance records');
  }

  // ✅ الخدمة تفتح withTenantTx بنفسها
  await service.remove(req.user.company_id, req.user.id, req.params.id);
  res.json({ success: true, message: 'Attendance record deleted' });
});

module.exports = { list, getOne, checkIn, checkOut, upsert, remove };