// workers/companyProvisioningWorker.js
const { pool } = require('../config/pool');
const { runStep, STEP_HANDLERS } = require('../services/companyBootstrapService');

// ═══════════════════════════════════════════════════════════════════════════
// CONFIG
// ═══════════════════════════════════════════════════════════════════════════

const CONFIG = {
  poll_interval_ms: 2000,               // كل 2 ثانية اسحب مهمة
  watchdog_interval_ms: 30000,          // كل 30 ثانية افحص المهام الميتة
  stale_job_timeout_ms: 10 * 60 * 1000, // 10 دقائق
  worker_id: `worker-${process.pid}-${Date.now()}`,
  backoff_seconds: [60, 300, 900, 1800, 3600],
};

// ═══════════════════════════════════════════════════════════════════════════
// STATE
// ═══════════════════════════════════════════════════════════════════════════

let isRunning = false;
let isShuttingDown = false;
let pollTimer = null;
let watchdogTimer = null;

// ═══════════════════════════════════════════════════════════════════════════
// LOGGING
// ═══════════════════════════════════════════════════════════════════════════

const log = (level, msg, meta = {}) => {
  const line = `[${new Date().toISOString()}] [provisioning-worker] [${level}] ${msg}`;
  if (level === 'error') console.error(line, meta);
  else if (level === 'warn') console.warn(line, meta);
  else console.log(line, meta);
};

// ═══════════════════════════════════════════════════════════════════════════
// WATCHDOG — استرداد المهام الميتة
// ═══════════════════════════════════════════════════════════════════════════

const runWatchdog = async () => {
  try {
    const res = await pool.query(
      `UPDATE company_provisioning_jobs
       SET status = 'pending',
           locked_at = NULL,
           locked_by = NULL,
           attempts = attempts + 1,
           last_error = COALESCE(last_error, '') || ' [watchdog: stale job recovered]',
           next_retry_at = NOW() + (
             CASE
               WHEN attempts + 1 >= 5 THEN INTERVAL '30 minutes'
               WHEN attempts + 1 >= 4 THEN INTERVAL '15 minutes'
               WHEN attempts + 1 >= 3 THEN INTERVAL '5 minutes'
               WHEN attempts + 1 >= 2 THEN INTERVAL '1 minute'
               ELSE INTERVAL '0 seconds'
             END
           )
       WHERE status = 'processing'
         AND locked_at < NOW() - ($1::bigint || ' milliseconds')::interval
         AND attempts < max_attempts
       RETURNING id, company_id, attempts`,
      [CONFIG.stale_job_timeout_ms]
    );

    if (res.rowCount > 0) {
      const jobIds = res.rows.map((r) => r.id);
      await pool.query(
        `UPDATE company_provisioning_steps
         SET status = 'pending',
             started_at = NULL
         WHERE job_id = ANY($1::uuid[])
           AND status = 'processing'`,
        [jobIds]
      );
    }

    const failRes = await pool.query(
      `UPDATE company_provisioning_jobs
       SET status = 'failed',
           locked_at = NULL,
           locked_by = NULL,
           completed_at = NULL,
           last_error = COALESCE(last_error, '') || ' [watchdog: max attempts exceeded]'
       WHERE status = 'processing'
         AND locked_at < NOW() - ($1::bigint || ' milliseconds')::interval
         AND attempts >= max_attempts
       RETURNING id, company_id`,
      [CONFIG.stale_job_timeout_ms]
    );

    if (failRes.rowCount > 0) {
      log('error', `watchdog marked ${failRes.rowCount} jobs as failed (max attempts)`, {
        jobs: failRes.rows,
      });
    }
  } catch (err) {
    log('error', 'watchdog failed', { error: err.message, stack: err.stack });
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// BACKOFF HELPER
// ═══════════════════════════════════════════════════════════════════════════

const getBackoffInterval = (attempts) => {
  const idx = Math.min(attempts - 1, CONFIG.backoff_seconds.length - 1);
  if (idx < 0) return '0 seconds';
  return `${CONFIG.backoff_seconds[idx]} seconds`;
};

// ═══════════════════════════════════════════════════════════════════════════
// PROCESS ONE JOB — يحاول تنفيذ خطوة واحدة
// ═══════════════════════════════════════════════════════════════════════════

const processOneJob = async () => {
  const client = await pool.connect();
  let jobId = null;
  let stepKey = null;

  try {
    await client.query('BEGIN');

    // 1) اسحب مهمة pending جاهزة
    const jobRes = await client.query(
      `SELECT id, company_id, attempts, max_attempts, options
       FROM company_provisioning_jobs
       WHERE status = 'pending'
         AND next_retry_at <= NOW()
       ORDER BY next_retry_at ASC, created_at ASC
       LIMIT 1
       FOR UPDATE SKIP LOCKED`
    );

    if (!jobRes.rowCount) {
      await client.query('COMMIT');
      return false;
    }

    const job = jobRes.rows[0];
    jobId = job.id;

    // 2) اقفل المهمة وحدّثها processing
    await client.query(
      `UPDATE company_provisioning_jobs
       SET status = 'processing',
           locked_at = NOW(),
           locked_by = $2,
           started_at = COALESCE(started_at, NOW())
       WHERE id = $1`,
      [job.id, CONFIG.worker_id]
    );

    // 3) ابحث عن أول step بحالة pending أو failed (مع attempts < 5)
    const stepRes = await client.query(
      `SELECT id, step_key, step_order, attempts
       FROM company_provisioning_steps
       WHERE job_id = $1
         AND status IN ('pending', 'failed')
         AND attempts < 5
       ORDER BY step_order ASC
       LIMIT 1
       FOR UPDATE`,
      [job.id]
    );

    // 4) لا يوجد steps متبقية → أكمل المهمة
    if (!stepRes.rowCount) {
      await client.query(
        `UPDATE company_provisioning_jobs
         SET status = 'completed',
             completed_at = NOW(),
             locked_at = NULL,
             locked_by = NULL,
             last_error = NULL
         WHERE id = $1`,
        [job.id]
      );
      await client.query('COMMIT');
      return true;
    }

    const step = stepRes.rows[0];
    stepKey = step.step_key;

    // 5) اقفل الخطوة وحدّثها processing
    await client.query(
      `UPDATE company_provisioning_steps
       SET status = 'processing',
           started_at = NOW(),
           attempts = attempts + 1
       WHERE id = $1`,
      [step.id]
    );

    const actorId = job.options?.createdBy || job.options?.userId || null;
    if (actorId) {
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [actorId]);
    }

    // 6) نفّذ الخطوة
    await runStep(stepKey, client, job.company_id, job.options || {});

    // 7) نجحت → step completed
    await client.query(
      `UPDATE company_provisioning_steps
       SET status = 'completed',
           completed_at = NOW(),
           last_error = NULL
       WHERE id = $1`,
      [step.id]
    );

    // 8) هل توجد steps متبقية؟ إذا لا → أكمل المهمة
    const remainingRes = await client.query(
      `SELECT COUNT(*)::int AS cnt
       FROM company_provisioning_steps
       WHERE job_id = $1
         AND status IN ('pending', 'failed')
         AND attempts < 5`,
      [job.id]
    );

    if (remainingRes.rows[0].cnt === 0) {
      await client.query(
        `UPDATE company_provisioning_jobs
         SET status = 'completed',
             completed_at = NOW(),
             locked_at = NULL,
             locked_by = NULL,
             last_error = NULL,
             attempts = 0
         WHERE id = $1`,
        [job.id]
      );
    } else {
      await client.query(
        `UPDATE company_provisioning_jobs
         SET status = 'pending',
             locked_at = NULL,
             locked_by = NULL,
             attempts = 0,
             next_retry_at = NOW()
         WHERE id = $1`,
        [job.id]
      );
    }

    await client.query('COMMIT');
    return true;

  } catch (err) {
    // فشل — rollback
    try { await client.query('ROLLBACK'); } catch (_) {}

    // اطبع الخطأ الحقيقي فوراً قبل أي استعلام تسجيل
    log('error', 'job step execution error', {
      job_id: jobId,
      step: stepKey,
      error: err.message,
      code: err.code || null,
    });

    // سجّل الفشل خارج transaction
    if (jobId) {
      try {
        const attemptsRes = await pool.query(
          `SELECT attempts, max_attempts FROM company_provisioning_jobs WHERE id = $1`,
          [jobId]
        );
        const attempts = (attemptsRes.rows[0]?.attempts || 0) + 1;
        const maxAttempts = attemptsRes.rows[0]?.max_attempts || 5;
        const willFail = attempts >= maxAttempts;
        const nextStatus = willFail ? 'failed' : 'pending';
        const backoff = getBackoffInterval(attempts);

        // ✅ cast صريح للبارامتر $2 في الموضعين لمنع inconsistent types
        await pool.query(
          `UPDATE company_provisioning_jobs
           SET status = $2::varchar(20),
               locked_at = NULL,
               locked_by = NULL,
               attempts = $3,
               last_error = $4,
               next_retry_at = CASE
                 WHEN $2::varchar(20) = 'pending' THEN NOW() + $5::interval
                 ELSE next_retry_at
               END
           WHERE id = $1`,
          [jobId, nextStatus, attempts, err.message, backoff]
        );

        // ✅ بعد ROLLBACK ترجع حالة الخطوة إلى pending وليس processing
        if (stepKey) {
          await pool.query(
            `UPDATE company_provisioning_steps
             SET status = $2::varchar(20),
                 attempts = attempts + 1,
                 last_error = $3
             WHERE job_id = $1
               AND step_key = $4
               AND status IN ('pending', 'processing', 'failed')`,
            [jobId, nextStatus, err.message, stepKey]
          );
        }

        log('error', 'job step failed', {
          job_id: jobId,
          step: stepKey,
          attempts,
          will_fail: willFail,
          error: err.message,
        });
      } catch (logErr) {
        log('error', 'failed to record job failure', {
          job_id: jobId,
          error: logErr.message,
        });
        return false;
      }
    }

    // ✅ أوقف الدوران السريع عند الفشل وانتظر poll_interval_ms
    return false;
  } finally {
    client.release();
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// MAIN LOOP
// ═══════════════════════════════════════════════════════════════════════════

const pollLoop = async () => {
  if (isShuttingDown) return;

  try {
    let processed = true;
    while (processed && !isShuttingDown) {
      processed = await processOneJob();
    }
  } catch (err) {
    log('error', 'poll loop error', { error: err.message, stack: err.stack });
  }

  if (!isShuttingDown) {
    pollTimer = setTimeout(pollLoop, CONFIG.poll_interval_ms);
  }
};

// ═══════════════════════════════════════════════════════════════════════════
// LIFECYCLE
// ═══════════════════════════════════════════════════════════════════════════

const start = () => {
  if (isRunning) return;
  isRunning = true;
  isShuttingDown = false;

  runWatchdog();
  watchdogTimer = setInterval(runWatchdog, CONFIG.watchdog_interval_ms);

  pollLoop();
};

const stop = async () => {
  if (!isRunning) return;
  isShuttingDown = true;

  if (pollTimer) clearTimeout(pollTimer);
  if (watchdogTimer) clearInterval(watchdogTimer);

  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    const activeRes = await pool.query(
      `SELECT COUNT(*)::int AS cnt
       FROM company_provisioning_jobs
       WHERE locked_by = $1 AND status = 'processing'`,
      [CONFIG.worker_id]
    );
    if (activeRes.rows[0].cnt === 0) break;
    await new Promise((r) => setTimeout(r, 500));
  }

  isRunning = false;
};

module.exports = {
  start,
  stop,
  processOneJob,
  runWatchdog,
  CONFIG,
};