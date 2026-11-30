// services/fiscalYearService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const FiscalYear = require('../models/FiscalYear');
const { setTenantContext } = require('./treasury/treasuryHelper');

// ═══════════════════════════════════════════════════════════════
// ثوابت
// ═══════════════════════════════════════════════════════════════
const ALLOWED_LOCK_STATES = new Set(['open', 'locked']);

// ═══════════════════════════════════════════════════════════════
// أدوات مساعدة
// ═══════════════════════════════════════════════════════════════
function mapPgFiscalError(err) {
  if (err instanceof ApiError) return err;

  if (err.code === '23505') {
    return new ApiError(409, 'رمز السنة المالية أو رقم الفترة المحاسبية موجود مسبقاً');
  }
  if (err.code === '23P01') {
    return new ApiError(409, 'توجد فترة محاسبية متداخلة مع النطاق الزمني المحدد لهذه الشركة');
  }
  if (err.code === '23503') {
    return new ApiError(400, 'مرجع مرتبط غير موجود أو غير صالح');
  }
  if (err.code === '23514' || err.code === '22007' || err.code === '22008') {
    return new ApiError(400, 'التواريخ أو القيم المدخلة غير صالحة أو تخالف قيود السنة المالية');
  }

  const msg = err?.message || '';
  if (
    err.code === 'P0001' ||
    msg.includes('draft journal entries') ||
    msg.includes('already closed') ||
    msg.includes('Cannot post journal entry')
  ) {
    return new ApiError(400, msg || 'تعذر إتمام عملية السنة أو الفترة المالية');
  }

  return err;
}

function validateDateRange(startDate, endDate, label = 'النطاق الزمني') {
  if (!startDate || !endDate) {
    throw new ApiError(400, `تاريخ البداية وتاريخ النهاية مطلوبان لـ (${label})`);
  }
  const s = new Date(startDate);
  const e = new Date(endDate);
  if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) {
    throw new ApiError(400, `صيغة التاريخ غير صالحة في (${label})`);
  }
  if (e < s) {
    throw new ApiError(400, `تاريخ النهاية يجب أن يكون مساوياً أو لاحقاً لتاريخ البداية في (${label})`);
  }
  return { start: s, end: e };
}

function buildMonthlyPeriods(startDateStr, endDateStr) {
  const start = new Date(`${String(startDateStr).slice(0, 10)}T00:00:00Z`);
  const end = new Date(`${String(endDateStr).slice(0, 10)}T00:00:00Z`);

  const periods = [];
  let cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  let periodNo = 1;

  while (cursor <= end) {
    const monthStart = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth(), 1));
    const monthEnd = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 0));

    const pStart = monthStart < start ? start : monthStart;
    const pEnd = monthEnd > end ? end : monthEnd;

    const fmt = (d) => d.toISOString().slice(0, 10);
    periods.push({
      period_no: periodNo,
      name: `${pStart.getUTCFullYear()}-${String(pStart.getUTCMonth() + 1).padStart(2, '0')}`,
      start_date: fmt(pStart),
      end_date: fmt(pEnd),
      status: 'open',
    });

    periodNo += 1;
    cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1));
  }

  return periods;
}

function normalizePeriods(rawPeriods, fiscalYear) {
  const { start: fyStart, end: fyEnd } = validateDateRange(
    fiscalYear.start_date,
    fiscalYear.end_date,
    'السنة المالية'
  );

  return rawPeriods.map((p, idx) => {
    const label = `الفترة رقم (${idx + 1})`;
    const periodNo = Number(p.period_no);
    if (!Number.isInteger(periodNo) || periodNo <= 0) {
      throw new ApiError(400, `رقم الفترة (period_no) يجب أن يكون عدداً صحيحاً موجباً في ${label}`);
    }
    if (!String(p.name || '').trim()) {
      throw new ApiError(400, `اسم الفترة (name) مطلوب في ${label}`);
    }

    const { start: pStart, end: pEnd } = validateDateRange(p.start_date, p.end_date, label);
    if (pStart < fyStart || pEnd > fyEnd) {
      throw new ApiError(400, `يجب أن تقع تواريخ ${label} ضمن حدود السنة المالية`);
    }

    const status = p.status || 'open';
    if (!FiscalYear.VALID_PERIOD_STATUSES.includes(status)) {
      throw new ApiError(400, `حالة الفترة غير صالحة في ${label}: ${status}`);
    }

    return {
      period_no: periodNo,
      name: String(p.name).trim(),
      start_date: String(p.start_date).slice(0, 10),
      end_date: String(p.end_date).slice(0, 10),
      status,
    };
  });
}

async function runInTenantTx(companyId, userId, exec) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    const result = await exec(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); }
    catch (e) { console.error('[fiscalYearService] ROLLBACK failed:', e.message); }
    throw mapPgFiscalError(err);
  } finally {
    client.release();
  }
}

// ═══════════════════════════════════════════════════════════════
// قراءة
// ═══════════════════════════════════════════════════════════════
async function list(companyId, filters = {}) {
  return FiscalYear.listYears(companyId, filters);
}

async function getById(companyId, id) {
  const year = await FiscalYear.findYearById(companyId, id);
  if (!year) throw new ApiError(404, 'السنة المالية غير موجودة');
  return year;
}

// ═══════════════════════════════════════════════════════════════
// إنشاء سنة — برقم فقط (DB function)
// ═══════════════════════════════════════════════════════════════
async function createFiscalYear(companyId, userId, year) {
  const yr = Number(year);
  if (!Number.isInteger(yr) || yr < 1900 || yr > 9999) {
    throw new ApiError(400, 'السنة المالية (year) غير صالحة');
  }

  return runInTenantTx(companyId, userId, async (client) => {
    const dup = await client.query(
      `SELECT 1 FROM fiscal_years WHERE company_id = $1 AND code = $2 FOR UPDATE`,
      [companyId, `FY-${yr}`]
    );
    if (dup.rowCount) {
      throw new ApiError(409, `السنة المالية ${yr} موجودة مسبقاً`);
    }

    const r = await client.query(
      `SELECT public.fn_create_fiscal_year_with_periods($1, $2) AS fy_id`,
      [companyId, yr]
    );

    const fyId = r.rows[0]?.fy_id;
    if (!fyId) return null;

    return FiscalYear.findYearById(companyId, fyId, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// إنشاء سنة مخصصة (فترات يدوية أو شهرية تلقائية)
// ═══════════════════════════════════════════════════════════════
async function createCustomFiscalYear(companyId, userId, payload = {}) {
  if (!String(payload.code || '').trim()) {
    throw new ApiError(400, 'رمز السنة المالية (code) مطلوب');
  }
  if (!String(payload.name || '').trim()) {
    throw new ApiError(400, 'اسم السنة المالية (name) مطلوب');
  }
  validateDateRange(payload.start_date, payload.end_date, 'السنة المالية');

  const status = payload.status || 'open';
  if (!FiscalYear.VALID_FISCAL_YEAR_STATUSES.includes(status)) {
    throw new ApiError(400, `حالة السنة المالية غير صالحة: ${status}`);
  }

  return runInTenantTx(companyId, userId, async (client) => {
    const created = await FiscalYear.create(
      companyId,
      {
        code: String(payload.code).trim(),
        name: String(payload.name).trim(),
        start_date: String(payload.start_date).slice(0, 10),
        end_date: String(payload.end_date).slice(0, 10),
        status,
      },
      client
    );

    if (Array.isArray(payload.periods) && payload.periods.length > 0) {
      const normalized = normalizePeriods(payload.periods, created);
      await FiscalYear.createPeriods(companyId, created.id, normalized, client);
    } else if (payload.generate_monthly_periods !== false) {
      const monthly = buildMonthlyPeriods(created.start_date, created.end_date);
      await FiscalYear.createPeriods(companyId, created.id, monthly, client);
    }

    return FiscalYear.findYearById(companyId, created.id, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// تحديث سنة
// ═══════════════════════════════════════════════════════════════
async function updateFiscalYear(companyId, userId, id, payload = {}) {
  return runInTenantTx(companyId, userId, async (client) => {
    const existing = await FiscalYear.lockById(companyId, id, client);
    if (!existing) throw new ApiError(404, 'السنة المالية غير موجودة');
    if (existing.status === 'closed') {
      throw new ApiError(400, 'لا يمكن تعديل سنة مالية مغلقة');
    }

    const effectiveStart = payload.start_date !== undefined ? payload.start_date : existing.start_date;
    const effectiveEnd = payload.end_date !== undefined ? payload.end_date : existing.end_date;
    validateDateRange(effectiveStart, effectiveEnd, 'السنة المالية');

    const patch = {};
    if (payload.code !== undefined) {
      if (!String(payload.code).trim()) throw new ApiError(400, 'رمز السنة المالية لا يمكن أن يكون فارغاً');
      patch.code = String(payload.code).trim();
    }
    if (payload.name !== undefined) {
      if (!String(payload.name).trim()) throw new ApiError(400, 'اسم السنة المالية لا يمكن أن يكون فارغاً');
      patch.name = String(payload.name).trim();
    }
    if (payload.start_date !== undefined) {
      patch.start_date = String(payload.start_date).slice(0, 10);
    }
    if (payload.end_date !== undefined) {
      patch.end_date = String(payload.end_date).slice(0, 10);
    }

    if (!Object.keys(patch).length) {
      throw new ApiError(400, 'لا توجد حقول للتحديث');
    }

    return FiscalYear.updateEditable(companyId, id, patch, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// إضافة فترات
// ═══════════════════════════════════════════════════════════════
async function addPeriods(companyId, userId, fiscalYearId, rawPeriods = []) {
  if (!Array.isArray(rawPeriods) || rawPeriods.length === 0) {
    throw new ApiError(400, 'يجب تمرير مصفوفة فترات محاسبية (periods)');
  }

  return runInTenantTx(companyId, userId, async (client) => {
    const year = await FiscalYear.lockById(companyId, fiscalYearId, client);
    if (!year) throw new ApiError(404, 'السنة المالية غير موجودة');
    if (year.status === 'closed') {
      throw new ApiError(400, 'لا يمكن إضافة فترات محاسبية إلى سنة مالية مغلقة');
    }

    const normalized = normalizePeriods(rawPeriods, year);
    await FiscalYear.createPeriods(companyId, fiscalYearId, normalized, client);
    return FiscalYear.findYearById(companyId, fiscalYearId, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// توليد الفترات الشهرية لسنة مالية موجودة
// يرفض التوليد إذا كانت هناك أي فترات موجودة مسبقاً
// ═══════════════════════════════════════════════════════════════
async function generatePeriods(companyId, userId, fiscalYearId) {
  return runInTenantTx(companyId, userId, async (client) => {
    // قفل السنة لمنع عمليتي توليد متزامنتين
    const year = await FiscalYear.lockById(
      companyId,
      fiscalYearId,
      client
    );

    if (!year) {
      throw new ApiError(404, 'السنة المالية غير موجودة');
    }

    if (year.status === 'closed') {
      throw new ApiError(
        400,
        'لا يمكن توليد فترات لسنة مالية مغلقة'
      );
    }

    // التأكد من عدم وجود أي فترات سابقة
    const existingPeriods = await FiscalYear.listPeriods(
      companyId,
      fiscalYearId,
      client
    );

    if (existingPeriods.length > 0) {
      throw new ApiError(
        409,
        'لا يمكن توليد الفترات؛ السنة المالية تحتوي بالفعل على فترات محاسبية'
      );
    }

    // التوليد وفق تاريخ بداية ونهاية السنة
    const monthlyPeriods = buildMonthlyPeriods(
      year.start_date,
      year.end_date
    );

    if (monthlyPeriods.length === 0) {
      throw new ApiError(
        400,
        'تعذر توليد الفترات المحاسبية لهذه السنة'
      );
    }

    await FiscalYear.createPeriods(
      companyId,
      fiscalYearId,
      monthlyPeriods,
      client
    );

    return FiscalYear.findYearById(
      companyId,
      fiscalYearId,
      client
    );
  });
}

// ═══════════════════════════════════════════════════════════════
// قفل/فتح فترة — open ↔ locked فقط (transitionPeriodStatus)
// ═══════════════════════════════════════════════════════════════
async function setPeriodStatus(companyId, userId, periodId, nextStatus) {
  if (!ALLOWED_LOCK_STATES.has(nextStatus)) {
    throw new ApiError(
      400,
      'الحالات المسموح بها هنا هي open أو locked فقط. لإغلاق الفترة استخدم closePeriod.'
    );
  }

  return runInTenantTx(companyId, userId, async (client) => {
    const period = await FiscalYear.findPeriodById(companyId, periodId, client);
    if (!period) throw new ApiError(404, 'الفترة المحاسبية غير موجودة');

    if (period.status === 'closed') {
      throw new ApiError(400, 'لا يمكن تعديل فترة مغلقة نهائياً');
    }

    const year = await FiscalYear.lockById(companyId, period.fiscal_year_id, client);
    if (year && year.status === 'closed') {
      throw new ApiError(400, 'لا يمكن تعديل فترة تابعة لسنة مالية مغلقة');
    }

    return FiscalYear.transitionPeriodStatus(companyId, periodId, nextStatus, userId, client);
  });
}

// alias للتوافق
async function setPeriodLockState(companyId, userId, periodId, targetStatus) {
  return setPeriodStatus(companyId, userId, periodId, targetStatus);
}

// ═══════════════════════════════════════════════════════════════
// إغلاق فترة — المسار الوحيد المسموح للإغلاق
// يستدعي fn_close_accounting_period (ينشئ القيود اللازمة)
// ═══════════════════════════════════════════════════════════════
async function closePeriod(companyId, userId, periodId) {
  return runInTenantTx(companyId, userId, async (client) => {
    const lockRes = await client.query(
      `SELECT id, status FROM accounting_periods
        WHERE id = $1 AND company_id = $2
        FOR UPDATE`,
      [periodId, companyId]
    );
    if (!lockRes.rowCount) {
      throw new ApiError(404, 'الفترة المحاسبية غير موجودة');
    }
    if (lockRes.rows[0].status === 'closed') {
      throw new ApiError(400, 'الفترة المحاسبية مغلقة مسبقاً');
    }

    await client.query(`SELECT public.fn_close_accounting_period($1, $2)`, [periodId, userId]);
    return FiscalYear.findPeriodById(companyId, periodId, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// إغلاق سنة — مع قيد الإقفال (DB function)
// ═══════════════════════════════════════════════════════════════
async function closeFiscalYear(companyId, userId, fiscalYearId, retainedEarningsAccountId = null) {
  return runInTenantTx(companyId, userId, async (client) => {
    const lockFy = await client.query(
      `SELECT id, status FROM fiscal_years
        WHERE id = $1 AND company_id = $2
        FOR UPDATE`,
      [fiscalYearId, companyId]
    );
    if (!lockFy.rowCount) {
      throw new ApiError(404, 'السنة المالية غير موجودة');
    }
    if (lockFy.rows[0].status === 'closed') {
      throw new ApiError(400, 'السنة المالية مغلقة مسبقاً');
    }

    if (retainedEarningsAccountId) {
      const accRes = await client.query(
        `SELECT id FROM chart_of_accounts
          WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [retainedEarningsAccountId, companyId]
      );
      if (!accRes.rowCount) {
        throw new ApiError(400, 'حساب الأرباح المحتجزة غير موجود أو غير نشط في هذه الشركة');
      }
    }

    const r = await client.query(
      `SELECT public.fn_close_fiscal_year($1, $2, $3) AS closing_journal_entry_id`,
      [fiscalYearId, retainedEarningsAccountId || null, userId]
    );
    const closingJournalEntryId = r.rows[0]?.closing_journal_entry_id || null;

    const updated = await FiscalYear.findYearById(companyId, fiscalYearId, client);

    return {
      fiscal_year: updated,
      closing_journal_entry_id: closingJournalEntryId,
    };
  });
}

// ═══════════════════════════════════════════════════════════════
// إغلاق سنة — بدون قيد (transitionStatus فقط) — للحالات الخاصة
// ═══════════════════════════════════════════════════════════════
async function closeYear(companyId, userId, id) {
  return runInTenantTx(companyId, userId, async (client) => {
    const year = await FiscalYear.lockById(companyId, id, client);
    if (!year) throw new ApiError(404, 'السنة المالية غير موجودة');
    if (year.status === 'closed') {
      throw new ApiError(400, 'السنة المالية مغلقة مسبقاً');
    }

    const periods = await FiscalYear.listPeriods(companyId, id, client);
    const hasOpenOrLocked = periods.some((p) => p.status !== 'closed');
    if (hasOpenOrLocked) {
      throw new ApiError(400, 'يجب إغلاق جميع الفترات المحاسبية التابعة للسنة المالية قبل إغلاق السنة');
    }

    return FiscalYear.transitionStatus(companyId, id, 'closed', userId, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// إعادة فتح سنة
// ═══════════════════════════════════════════════════════════════
async function reopenFiscalYear(companyId, userId, id) {
  return runInTenantTx(companyId, userId, async (client) => {
    const year = await FiscalYear.lockById(companyId, id, client);
    if (!year) throw new ApiError(404, 'السنة المالية غير موجودة');
    if (year.status !== 'closed') {
      throw new ApiError(400, 'السنة المالية مفتوحة بالفعل');
    }

    return FiscalYear.transitionStatus(companyId, id, 'open', userId, client);
  });
}

// ═══════════════════════════════════════════════════════════════
// حذف سنة
// ═══════════════════════════════════════════════════════════════
async function removeFiscalYear(companyId, userId, id) {
  return runInTenantTx(companyId, userId, async (client) => {
    const year = await FiscalYear.lockById(companyId, id, client);
    if (!year) throw new ApiError(404, 'السنة المالية غير موجودة');
    if (year.status === 'closed') {
      throw new ApiError(400, 'لا يمكن حذف سنة مالية مغلقة');
    }

    const deleted = await FiscalYear.remove(companyId, id, client);
    return { deleted };
  });
}

// ═══════════════════════════════════════════════════════════════
// إنشاء ذكي
// ═══════════════════════════════════════════════════════════════
async function createYear(companyId, userId, payload = {}) {
  if (payload && payload.year !== undefined && !payload.code && !payload.start_date) {
    return createFiscalYear(companyId, userId, payload.year);
  }
  return createCustomFiscalYear(companyId, userId, payload);
}

// ═══════════════════════════════════════════════════════════════
// التصدير
// ═══════════════════════════════════════════════════════════════
module.exports = {
  // قراءة
  list,
  getById,
  // إنشاء
  createFiscalYear,
  createCustomFiscalYear,
  createYear,
  // تحديث
  updateFiscalYear,
  // فترات
  addPeriods,
  generatePeriods,
  setPeriodStatus,        // open/locked فقط
  setPeriodLockState,     // alias
  closePeriod,            // الإغلاق الحقيقي (fn_close_accounting_period)
  // سنة
  closeFiscalYear,        // مع قيد إقفال
  closeYear,              // بدون قيد
  reopenFiscalYear,
  removeFiscalYear,
};