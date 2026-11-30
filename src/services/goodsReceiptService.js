// services/fiscalPeriodService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');
const FiscalYear = require('../models/FiscalYear');

const MONTH_NAMES_AR = [
  'يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
  'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر',
];

function buildMonthlyPeriods(startDateStr, endDateStr) {
  const start = new Date(`${startDateStr}T00:00:00Z`);
  const end = new Date(`${endDateStr}T00:00:00Z`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) {
    throw new ApiError(400, 'نطاق التواريخ غير صالح');
  }

  const periods = [];
  let cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
  let periodNo = 1;

  while (cursor <= end) {
    const y = cursor.getUTCFullYear();
    const m = cursor.getUTCMonth();

    const monthStart = new Date(Date.UTC(y, m, 1));
    const monthEnd = new Date(Date.UTC(y, m + 1, 0));

    const pStart = monthStart < start ? start : monthStart;
    const pEnd = monthEnd > end ? end : monthEnd;

    periods.push({
      period_no: periodNo++,
      name: `${MONTH_NAMES_AR[m]} ${y}`,
      start_date: pStart.toISOString().slice(0, 10),
      end_date: pEnd.toISOString().slice(0, 10),
    });

    cursor = new Date(Date.UTC(y, m + 1, 1));
  }

  return periods;
}

async function listYears(companyId) {
  return FiscalYear.listYears(companyId);
}

async function getYearById(companyId, id) {
  const year = await FiscalYear.findYearById(companyId, id);
  if (!year) throw new ApiError(404, 'السنة المالية غير موجودة');
  return year;
}

async function createYear(companyId, userId, { code, name, start_date, end_date, auto_generate_periods = true, periods }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
      [String(companyId), userId ? String(userId) : '']
    );

    if (new Date(end_date) < new Date(start_date)) {
      throw new ApiError(400, 'تاريخ النهاية يجب أن يكون أكبر من أو يساوي تاريخ البداية');
    }

    // منع تداخل السنوات المالية
    const overlap = await client.query(
      `SELECT code, name FROM fiscal_years
       WHERE company_id = $1
         AND daterange(start_date, end_date, '[]') && daterange($2::date, $3::date, '[]')
       LIMIT 1`,
      [companyId, start_date, end_date]
    );
    if (overlap.rowCount) {
      throw new ApiError(400, `تتداخل التواريخ مع السنة المالية (${overlap.rows[0].name})`);
    }

    const { rows } = await client.query(
      `INSERT INTO fiscal_years (company_id, code, name, start_date, end_date, status)
       VALUES ($1, $2, $3, $4, $5, 'open')
       RETURNING *`,
      [companyId, code.trim(), name.trim(), start_date, end_date]
    );
    const fy = rows[0];

    let targetPeriods = [];
    if (Array.isArray(periods) && periods.length > 0) {
      targetPeriods = periods;
    } else if (auto_generate_periods) {
      targetPeriods = buildMonthlyPeriods(start_date, end_date);
    }

    for (const p of targetPeriods) {
      await client.query(
        `INSERT INTO accounting_periods (company_id, fiscal_year_id, period_no, name, start_date, end_date, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'open')`,
        [companyId, fy.id, p.period_no, p.name, p.start_date, p.end_date]
      );
    }

    const full = await FiscalYear.findYearById(companyId, fy.id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23505') {
      throw new ApiError(409, 'كود السنة المالية موجود مسبقاً');
    }
    if (err.code === '23P01') {
      throw new ApiError(400, 'توجد فترة محاسبية متداخلة مع هذه التواريخ');
    }
    throw err;
  } finally {
    client.release();
  }
}

async function generatePeriods(companyId, fiscalYearId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const fy = await FiscalYear.findYearById(companyId, fiscalYearId, client);
    if (!fy) throw new ApiError(404, 'السنة المالية غير موجودة');
    if (fy.periods.length > 0) {
      throw new ApiError(400, 'الفترات المحاسبية مولّدة مسبقاً لهذه السنة');
    }

    const periods = buildMonthlyPeriods(
      fy.start_date.toISOString ? fy.start_date.toISOString().slice(0, 10) : String(fy.start_date).slice(0, 10),
      fy.end_date.toISOString ? fy.end_date.toISOString().slice(0, 10) : String(fy.end_date).slice(0, 10)
    );

    for (const p of periods) {
      await client.query(
        `INSERT INTO accounting_periods (company_id, fiscal_year_id, period_no, name, start_date, end_date, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'open')`,
        [companyId, fy.id, p.period_no, p.name, p.start_date, p.end_date]
      );
    }

    const full = await FiscalYear.findYearById(companyId, fiscalYearId, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    if (err.code === '23P01') {
      throw new ApiError(400, 'تداخل في تواريخ الفترات المحاسبية');
    }
    throw err;
  } finally {
    client.release();
  }
}

async function updatePeriodStatus(companyId, userId, periodId, status) {
  if (!['open', 'locked', 'closed'].includes(status)) {
    throw new ApiError(400, 'حالة الفترة غير صالحة');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const period = await FiscalYear.findPeriodById(companyId, periodId, client);
    if (!period) throw new ApiError(404, 'الفترة المحاسبية غير موجودة');

    if (period.fiscal_year_status === 'closed' && status === 'open') {
      throw new ApiError(400, 'لا يمكن إعادة فتح فترة ضمن سنة مالية مغلقة');
    }

    // التحقق من عدم وجود قيود مسودة غير مرحلة عند الإغلاق النهائي
    if (status === 'closed') {
      const drafts = await client.query(
        `SELECT COUNT(*)::int AS cnt
         FROM journal_entries
         WHERE company_id = $1
           AND status = 'draft'
           AND entry_date BETWEEN $2 AND $3`,
        [companyId, period.start_date, period.end_date]
      );
      if (drafts.rows[0].cnt > 0) {
        throw new ApiError(
          400,
          `يوجد ${drafts.rows[0].cnt} قيد/قيود مسودة غير مرحلة ضمن هذه الفترة. يرجى ترحيلها أو حذفها قبل الإغلاق.`
        );
      }
    }

    const { rows } = await client.query(
      `UPDATE accounting_periods
       SET status = $1,
           closed_by = CASE WHEN $1 IN ('locked', 'closed') THEN $2 ELSE NULL END,
           closed_at = CASE WHEN $1 IN ('locked', 'closed') THEN NOW() ELSE NULL END
       WHERE id = $3 AND company_id = $4
       RETURNING *`,
      [status, userId, periodId, companyId]
    );

    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function closeYear(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
      [String(companyId), userId ? String(userId) : '']
    );

    const fy = await FiscalYear.findYearById(companyId, id, client);
    if (!fy) throw new ApiError(404, 'السنة المالية غير موجودة');
    if (fy.status === 'closed') throw new ApiError(400, 'السنة المالية مغلقة مسبقاً');

    const drafts = await client.query(
      `SELECT COUNT(*)::int AS cnt FROM journal_entries
       WHERE company_id = $1 AND status = 'draft' AND entry_date BETWEEN $2 AND $3`,
      [companyId, fy.start_date, fy.end_date]
    );
    if (drafts.rows[0].cnt > 0) {
      throw new ApiError(
        400,
        `لا يمكن إغلاق السنة المالية لوجود ${drafts.rows[0].cnt} قيد/قيود مسودة غير مرحلة`
      );
    }

    await client.query(
      `UPDATE accounting_periods
       SET status = 'closed',
           closed_by = COALESCE(closed_by, $1),
           closed_at = COALESCE(closed_at, NOW())
       WHERE fiscal_year_id = $2 AND company_id = $3 AND status <> 'closed'`,
      [userId, id, companyId]
    );

    await client.query(
      `UPDATE fiscal_years
       SET status = 'closed', closed_by = $1, closed_at = NOW()
       WHERE id = $2 AND company_id = $3`,
      [userId, id, companyId]
    );

    const full = await FiscalYear.findYearById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function reopenYear(companyId, userId, id) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`,
      [String(companyId), userId ? String(userId) : '']
    );

    const fy = await FiscalYear.findYearById(companyId, id, client);
    if (!fy) throw new ApiError(404, 'السنة المالية غير موجودة');
    if (fy.status === 'open') throw new ApiError(400, 'السنة المالية مفتوحة بالفعل');

    await client.query(
      `UPDATE fiscal_years
       SET status = 'open', closed_by = NULL, closed_at = NULL
       WHERE id = $1 AND company_id = $2`,
      [id, companyId]
    );

    const full = await FiscalYear.findYearById(companyId, id, client);
    await client.query('COMMIT');
    return full;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  listYears,
  getYearById,
  createYear,
  generatePeriods,
  updatePeriodStatus,
  closeYear,
  reopenYear,
};