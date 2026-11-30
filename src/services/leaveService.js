// services/leaveService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const settingsService = require('./settingsService');
const LeaveRequest = require('../models/LeaveRequest');
const LeaveType = require('../models/LeaveType');
// const LeaveBalance = require('../models/LeaveBalance'); // عند الحاجة لخصم الرصيد
const {
  sendHrNotification,
  notifyManagers,
} = require('./hr/notificationHelper');

const round1 = (n) => Math.round((Number(n) || 0) * 10) / 10;

const daysBetween = (startDate, endDate) => {
  const s = new Date(startDate);
  const e = new Date(endDate);
  if (isNaN(s) || isNaN(e)) throw new ApiError(400, 'Invalid dates');
  if (e < s) throw new ApiError(400, 'end_date cannot be before start_date');
  const ms = e.getTime() - s.getTime();
  return round1(ms / (1000 * 60 * 60 * 24) + 1);
};

/**
 * غلاف موحّد لتنفيذ العملية داخل معاملة واحدة.
 * الإشعارات تُنفَّذ بعد COMMIT (خارج المعاملة).
 */
const runInTx = async (exec) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await exec(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); }
    catch (e) { console.error('[leaveService] ROLLBACK failed:', e.message); }
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════
// CREATE
// ═══════════════════════════════════════════════════════════════
const createRequest = async (companyId, userId, payload) => {
  const { employee_id, leave_type_id, start_date, end_date, reason } = payload;

  // تنفيذ كل الفحوصات + الإنشاء داخل معاملة
  const { request, empInfo, ltInfo, autoApprove } = await runInTx(async (client) => {
    // 1) الموظف
    const emp = await client.query(
      `SELECT id, full_name, user_id, status FROM employees
        WHERE id = $1 AND company_id = $2`,
      [employee_id, companyId]
    );
    if (!emp.rowCount) throw new ApiError(404, 'Employee not found');
    if (['terminated', 'resigned'].includes(emp.rows[0].status)) {
      throw new ApiError(400, `Cannot request leave for employee with status: ${emp.rows[0].status}`);
    }
    const empInfo = emp.rows[0];

    // 2) نوع الإجازة
    const ltInfo = await LeaveType.findActiveById(companyId, leave_type_id, client);
    if (!ltInfo) throw new ApiError(404, 'Leave type not found or inactive');

    // 3) حساب الأيام
    const daysCount = daysBetween(start_date, end_date);

    // 4) الإعدادات
    const settings = await settingsService.getMany(companyId, [
      'hr_leave_max_consecutive_days',
      'hr_leave_min_notice_days',
      'hr_leave_max_pending_requests',
      'hr_leave_allow_overlap',
      'hr_leave_require_attachment',
      'hr_leave_auto_approve_sick',
    ], client);

    // 5) max consecutive
    const maxConsecutive = Number(settings.hr_leave_max_consecutive_days ?? 30);
    if (maxConsecutive > 0 && daysCount > maxConsecutive) {
      throw new ApiError(400, `الحد الأقصى ${maxConsecutive} يوم متتالي — الطلب ${daysCount} يوم`);
    }

    // 6) min notice
    const minNotice = Number(settings.hr_leave_min_notice_days ?? 0);
    if (minNotice > 0 && ltInfo.requires_approval) {
      const daysNotice = Math.floor((new Date(start_date) - new Date()) / (1000 * 60 * 60 * 24));
      if (daysNotice < minNotice) {
        throw new ApiError(400, `يجب تقديم الطلب قبل ${minNotice} يوم على الأقل من تاريخ البداية`);
      }
    }

    // 7) max pending
    const maxPending = Number(settings.hr_leave_max_pending_requests ?? 0);
    if (maxPending > 0) {
      const c = await LeaveRequest.countPending(companyId, employee_id, client);
      if (c >= maxPending) {
        throw new ApiError(400, `لديك ${c} طلب معلق — الحد الأقصى ${maxPending}`);
      }
    }

    // 8) التداخل
    if (!settings.hr_leave_allow_overlap) {
      const overlap = await LeaveRequest.hasOverlap(companyId, employee_id, start_date, end_date, client);
      if (overlap) throw new ApiError(400, 'يوجد طلب إجازة متداخل مع هذه الفترة');
    }

    // 9) auto-approve للمرضية
    const isSick = ltInfo.is_sick_leave === true;
    const autoApprove = !!settings.hr_leave_auto_approve_sick && isSick;
    const initialStatus = autoApprove ? 'approved' : 'pending';

    // 10) إنشاء الطلب عبر المودل
    const request = await LeaveRequest.create(companyId, {
      employee_id,
      leave_type_id,
      start_date,
      end_date,
      days_count: daysCount,
      reason,
      status: initialStatus,
      approved_at: autoApprove ? new Date() : null,
    }, client);

    return { request, empInfo, ltInfo, autoApprove };
  });

  // ⬇️ الإشعارات بعد COMMIT (لا تُفشل العملية إن فشلت)
  try {
    const daysCount = Number(request.days_count);
    await notifyManagers({
      companyId,
      settingKey: 'hr_notify_leave_request',
      type: 'hr.leave_request',
      title: '📅 طلب إجازة جديد',
      message: `${empInfo.full_name} طلب إجازة ${ltInfo.name} من ${request.start_date} إلى ${request.end_date} (${daysCount} يوم)`,
      referenceType: 'leave_request',
      referenceId: request.id,
      metadata: {
        employee_id,
        employee_name: empInfo.full_name,
        leave_type_id,
        leave_type_name: ltInfo.name,
        days_count: daysCount,
        auto_approved: autoApprove,
      },
      excludeUserId: userId,
      uniqueKey: `leave_request:${request.id}`,
    });

    if (autoApprove && empInfo.user_id) {
      await sendHrNotification({
        companyId,
        settingKey: 'hr_notify_leave_approved',
        userId: empInfo.user_id,
        type: 'hr.leave_approved',
        title: '✅ تم اعتماد إجازتك تلقائياً',
        message: `تم اعتماد إجازتك ${ltInfo.name} من ${request.start_date} إلى ${request.end_date} (${daysCount} يوم)`,
        referenceType: 'leave_request',
        referenceId: request.id,
        metadata: { days_count: daysCount, auto_approved: true },
        uniqueKey: `leave_approved:${request.id}`,
      });
    }
  } catch (e) {
    console.error('[leaveService] notify after create failed:', e.message);
  }

  return request;
};

// ═══════════════════════════════════════════════════════════════
// APPROVE
// ═══════════════════════════════════════════════════════════════
const approve = async (companyId, userId, requestId, payload = {}) => {
  const { req, updated } = await runInTx(async (client) => {
    const req = await LeaveRequest.lockById(companyId, requestId, client);
    if (!req) throw new ApiError(404, 'Leave request not found');
    if (req.status !== 'pending') {
      throw new ApiError(400, `Cannot approve request in status: ${req.status}`);
    }

    const updated = await LeaveRequest.updateStatus(companyId, requestId, {
      status: 'approved',
      approved_by: userId,
      approved_at: new Date(),
      rejection_reason: payload.rejection_reason || null,
    }, client);

    return { req, updated };
  });

  // إشعار بعد COMMIT
  try {
    if (req.employee_user_id) {
      await sendHrNotification({
        companyId,
        settingKey: 'hr_notify_leave_approved',
        userId: req.employee_user_id,
        type: 'hr.leave_approved',
        title: '✅ تم اعتماد إجازتك',
        message: `تم اعتماد إجازتك من ${req.start_date} إلى ${req.end_date} (${req.days_count} يوم)`,
        referenceType: 'leave_request',
        referenceId: requestId,
        metadata: { days_count: req.days_count },
        uniqueKey: `leave_approved:${requestId}`,
      });
    }
  } catch (e) {
    console.error('[leaveService] approve notify failed:', e.message);
  }

  return updated;
};

// ═══════════════════════════════════════════════════════════════
// REJECT
// ═══════════════════════════════════════════════════════════════
const reject = async (companyId, userId, requestId, payload = {}) => {
  const { req, updated } = await runInTx(async (client) => {
    const req = await LeaveRequest.lockById(companyId, requestId, client);
    if (!req) throw new ApiError(404, 'Leave request not found');
    if (req.status !== 'pending') {
      throw new ApiError(400, `Cannot reject request in status: ${req.status}`);
    }

    const updated = await LeaveRequest.updateStatus(companyId, requestId, {
      status: 'rejected',
      approved_by: userId,
      approved_at: new Date(),
      rejection_reason: payload.rejection_reason || null,
    }, client);

    return { req, updated };
  });

  try {
    if (req.employee_user_id) {
      await sendHrNotification({
        companyId,
        settingKey: 'hr_notify_leave_approved', // احتفظت بنفس المفتاح كما في الأصل
        userId: req.employee_user_id,
        type: 'hr.leave_rejected',
        title: '❌ تم رفض طلب الإجازة',
        message: `تم رفض طلب إجازتك${payload.rejection_reason ? ' — ' + payload.rejection_reason : ''}`,
        referenceType: 'leave_request',
        referenceId: requestId,
        metadata: { rejection_reason: payload.rejection_reason || null },
        uniqueKey: `leave_rejected:${requestId}`,
      });
    }
  } catch (e) {
    console.error('[leaveService] reject notify failed:', e.message);
  }

  return updated;
};

// ═══════════════════════════════════════════════════════════════
// CANCEL
// ═══════════════════════════════════════════════════════════════
const cancel = async (companyId, requestId, payload = {}) => {
  const { req, updated } = await runInTx(async (client) => {
    const req = await LeaveRequest.lockById(companyId, requestId, client);
    if (!req) throw new ApiError(404, 'Leave request not found');
    if (!['pending', 'approved'].includes(req.status)) {
      throw new ApiError(400, `Cannot cancel request in status: ${req.status}`);
    }

    const updated = await LeaveRequest.updateStatus(companyId, requestId, {
      status: 'cancelled',
      rejection_reason: payload.cancel_reason || null,
    }, client);

    return { req, updated };
  });

  try {
    if (req.employee_user_id) {
      await sendHrNotification({
        companyId,
        settingKey: 'hr_notify_leave_approved', // احتفظت بنفس المفتاح كما في الأصل
        userId: req.employee_user_id,
        type: 'hr.leave_cancelled',
        title: '🚫 تم إلغاء طلب الإجازة',
        message: `تم إلغاء طلب الإجازة${payload.cancel_reason ? ' — ' + payload.cancel_reason : ''}`,
        referenceType: 'leave_request',
        referenceId: requestId,
        metadata: { cancel_reason: payload.cancel_reason || null },
        uniqueKey: `leave_cancelled:${requestId}`,
      });
    }
  } catch (e) {
    console.error('[leaveService] cancel notify failed:', e.message);
  }

  return updated;
};

module.exports = { createRequest, approve, reject, cancel, daysBetween };