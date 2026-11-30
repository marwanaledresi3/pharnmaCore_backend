// services/companyProvisioningService.js
const { pool } = require('../config/pool');
const ApiError = require('../errors/ApiError');

// ═══════════════════════════════════════════════════════════════════════════
// STEP DEFINITIONS — مصدر الحقيقة الوحيد لترتيب المراحل
// ═══════════════════════════════════════════════════════════════════════════

const STEPS = [
  { key: 'chart_of_accounts',    order: 1,  label_ar: 'إنشاء دليل الحسابات' },
  { key: 'cash_register',        order: 2,  label_ar: 'إنشاء الصندوق الرئيسي' },
  { key: 'tax_rates',            order: 3,  label_ar: 'ضبط الضرائب الافتراضية' },
  { key: 'warehouses',           order: 4,  label_ar: 'إنشاء المستودع الرئيسي' },
  { key: 'cost_centers',         order: 5,  label_ar: 'إنشاء مركز التكلفة' },
  { key: 'roles_and_permissions',order: 6,  label_ar: 'إنشاء الأدوار والصلاحيات' },
  { key: 'company_settings',     order: 7,  label_ar: 'ضبط إعدادات الشركة' },
  { key: 'industry_and_modules', order: 8,  label_ar: 'تجهيز النشاط التجاري والوحدات' },
  { key: 'fiscal_year',          order: 9,  label_ar: 'إنشاء السنة المالية' },
  { key: 'assign_owner',         order: 10, label_ar: 'إسناد دور المالك وتفعيل الشركة' },
];

const STEP_KEYS = STEPS.map((s) => s.key);

// ═══════════════════════════════════════════════════════════════════════════
// enqueueInitialJob — يُستدعى داخل transaction التسجيل
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ينشئ مهمة تهيئة أولية + صفوف كل الخطوات (pending).
 * idempotentة: إذا وُجدت مهمة سابقة لنفس الشركة، لا يُنشئ duplicates.
 *
 * @param {Object} client - pg client داخل transaction
 * @param {string} companyId
 * @param {Object} options - { createdBy }
 * @returns {{ job_id: string, status: string, created: boolean }}
 */
const enqueueInitialJob = async (client, companyId, options = {}) => {
  if (!companyId) throw new ApiError(400, 'companyId is required');

  // 1) INSERT المهمة — ON CONFLICT DO NOTHING للـ unique partial index
  const jobInsert = await client.query(
  `INSERT INTO company_provisioning_jobs (company_id, job_type, status, options)
   VALUES ($1, 'initial_bootstrap', 'pending', $2::jsonb)
   ON CONFLICT (company_id, job_type) WHERE job_type = 'initial_bootstrap'
   DO NOTHING
   RETURNING id, status`,
  [companyId, JSON.stringify(options)]
);

  let jobId;
  let created = false;

  if (jobInsert.rowCount > 0) {
    jobId = jobInsert.rows[0].id;
    created = true;

    // 2) أنشئ صفوف كل الخطوات (pending) — batch insert
    const stepValues = STEPS.map((s) => `($1, '${s.key}', ${s.order}, 'pending')`).join(',');
    await client.query(
      `INSERT INTO company_provisioning_steps (job_id, step_key, step_order, status)
       VALUES ${stepValues}
       ON CONFLICT (job_id, step_key) DO NOTHING`,
      [jobId]
    );
  } else {
    // المهمة موجودة مسبقاً — اجلب الـ id
    const existing = await client.query(
      `SELECT id, status FROM company_provisioning_jobs
       WHERE company_id = $1 AND job_type = 'initial_bootstrap'`,
      [companyId]
    );
    jobId = existing.rows[0].id;
    created = false;
  }

  return { job_id: jobId, status: created ? 'pending' : 'existing', created };
};

// ═══════════════════════════════════════════════════════════════════════════
// getJobStatus — يُستخدم من API الحالة ومن Flutter
// ═══════════════════════════════════════════════════════════════════════════

/**
 * يرجّع حالة المهمة + قائمة الخطوات + تقدم حقيقي.
 *
 * @param {string} companyId
 * @param {Object} db - pool أو client
 * @returns {Object|null}
 */
const getJobStatus = async (companyId, db = pool) => {
  const jobRes = await db.query(
    `SELECT id, company_id, status, attempts, max_attempts,
            last_error, next_retry_at, started_at, completed_at, created_at
     FROM company_provisioning_jobs
     WHERE company_id = $1 AND job_type = 'initial_bootstrap'
     LIMIT 1`,
    [companyId]
  );

  if (!jobRes.rowCount) return null;

  const job = jobRes.rows[0];

  const stepsRes = await db.query(
    `SELECT step_key, step_order, status, attempts, last_error,
            started_at, completed_at
     FROM company_provisioning_steps
     WHERE job_id = $1
     ORDER BY step_order ASC`,
    [job.id]
  );

  const steps = stepsRes.rows.map((s) => {
    const def = STEPS.find((d) => d.key === s.step_key);
    return {
      key: s.step_key,
      order: s.step_order,
      label_ar: def ? def.label_ar : s.step_key,
      status: s.status,
      attempts: s.attempts,
      last_error: s.status === 'failed' ? s.last_error : null,
      started_at: s.started_at,
      completed_at: s.completed_at,
    };
  });

  const completedCount = steps.filter((s) => s.status === 'completed').length;
  const totalCount = steps.length;
  const progress_percent = totalCount > 0
    ? Math.round((completedCount / totalCount) * 100)
    : 0;

  return {
    job_id: job.id,
    company_id: job.company_id,
    status: job.status,
    attempts: job.attempts,
    max_attempts: job.max_attempts,
    last_error: job.last_error,
    next_retry_at: job.next_retry_at,
    started_at: job.started_at,
    completed_at: job.completed_at,
    created_at: job.created_at,
    progress: {
      completed_steps: completedCount,
      total_steps: totalCount,
      percent: progress_percent,
    },
    steps,
  };
};

// ═══════════════════════════════════════════════════════════════════════════
// retryJob — يُستخدم من API إعادة المحاولة (للمالك)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * يعيد المهمة إلى pending ليعيد الـ Worker المحاولة.
 * - يسمح فقط إذا status IN ('failed', 'pending') — لا يلمس 'processing' أو 'completed'.
 * - يصفر attempts ليعطي المستخدم فرصة كاملة.
 * - يصفّر الخطوات failed إلى pending (لكن يبقي completed كما هي).
 *
 * @param {string} companyId
 * @param {string} userId - للتدقيق (اختياري حالياً)
 * @returns {{ job_id: string, status: string, reset_steps: number }}
 */
const retryJob = async (companyId, userId = null) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1) اقفل المهمة
    const lockRes = await client.query(
      `SELECT id, status, job_type
       FROM company_provisioning_jobs
       WHERE company_id = $1 AND job_type = 'initial_bootstrap'
       FOR UPDATE`,
      [companyId]
    );

    if (!lockRes.rowCount) {
      throw new ApiError(404, 'No provisioning job found for this company');
    }

    const job = lockRes.rows[0];

    if (job.status === 'completed') {
      throw new ApiError(409, 'Provisioning already completed');
    }
    if (job.status === 'processing') {
      throw new ApiError(409, 'Provisioning is currently processing — retry later');
    }
    if (job.status !== 'failed' && job.status !== 'pending') {
      throw new ApiError(409, `Cannot retry job in status: ${job.status}`);
    }

    // 2) أعد ضبط الخطوات failed → pending (completed تبقى كما هي)
    const resetRes = await client.query(
      `UPDATE company_provisioning_steps
       SET status = 'pending',
           attempts = 0,
           last_error = NULL,
           started_at = NULL
       WHERE job_id = $1 AND status = 'failed'
       RETURNING id`,
      [job.id]
    );

    // 3) أعد ضبط المهمة
    await client.query(
      `UPDATE company_provisioning_jobs
       SET status = 'pending',
           attempts = 0,
           last_error = NULL,
           next_retry_at = NOW(),
           locked_at = NULL,
           locked_by = NULL,
           started_at = NULL
       WHERE id = $1`,
      [job.id]
    );

    await client.query('COMMIT');

    return {
      job_id: job.id,
      status: 'pending',
      reset_steps: resetRes.rowCount,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// Exports
// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  STEPS,
  STEP_KEYS,
  enqueueInitialJob,
  getJobStatus,
  retryJob,
};