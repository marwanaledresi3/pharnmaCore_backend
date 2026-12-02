// jobs/salesQuotationExpiryJob.js
const cron = require('node-cron');
const { pool } = require('../config/pool');
const { setTenantContext } = require('../services/treasury/treasuryHelper');

/**
 * ═══════════════════════════════════════════════════════════════════
 * Sales Quotation Expiry Job
 * ═══════════════════════════════════════════════════════════════════
 * يحوّل عروض أسعار العملاء المنتهية الصلاحية إلى حالة 'expired'.
 *
 * - يعمل يومياً الساعة 02:00 صباحاً (قابل للتخصيص عبر ENV).
 * - idempotent: آمن للتشغيل أكثر من مرة.
 * - لا يحتاج userId (عملية نظامية).
 * - يستخدم company_id للفصل بين المستأجرين.
 *
 * الحالات المؤهلة للانتقال إلى expired:
 *   draft, approved, sent, accepted  →  expired
 *   (لا نلمس: pending_approval, returned_for_edit, rejected,
 *    converted, cancelled — فهي حالات نهائية أو قيد المعالجة)
 *
 * متغيرات البيئة الاختيارية:
 *   SQ_EXPIRY_CRON        (افتراضي: '0 2 * * *' — يومياً 02:00)
 *   SQ_EXPIRY_BATCH_SIZE  (افتراضي: 500 — حجم الدفعة لكل شركة)
 *   SQ_EXPIRY_DISABLED    (='1' لتعطيل المهمة كلياً)
 * ═══════════════════════════════════════════════════════════════════
 */

const SQ_EXPIRY_CRON = process.env.SQ_EXPIRY_CRON || '0 2 * * *';
const SQ_EXPIRY_BATCH_SIZE = Math.max(Number(process.env.SQ_EXPIRY_BATCH_SIZE) || 500, 1);
const SQ_EXPIRY_DISABLED = process.env.SQ_EXPIRY_DISABLED === '1';

/**
 * هل يمكن لهذا اليوم أن يُنفّذ المهمة؟ (منع التشغيل المتزامن)
 */
let isRunning = false;

/**
 * تنفيذ المهمة لشركة واحدة
 * @returns {Promise<number>} عدد الصفوف المحدّثة
 */
async function expireForCompany(companyId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, null);

    // نستخدم subquery لتحديد الصفوف (لتجاوز LIMIT مع UPDATE في PG)
    const upd = await client.query(
      `WITH to_expire AS (
         SELECT id
           FROM sales_quotations
          WHERE company_id = $1
            AND status IN ('draft', 'approved', 'sent', 'accepted')
            AND valid_until < CURRENT_DATE
            AND converted_sales_order_id IS NULL
          ORDER BY valid_until ASC
          LIMIT $2
          FOR UPDATE SKIP LOCKED
       )
       UPDATE sales_quotations sq
          SET status = 'expired',
              updated_at = NOW()
         FROM to_expire te
        WHERE sq.id = te.id
        RETURNING sq.id`,
      [companyId, SQ_EXPIRY_BATCH_SIZE]
    );

    const updatedCount = upd.rowCount || 0;

    // إشعار (اختياري): سجّل العدد في audit_logs إن أردت
    if (updatedCount > 0) {
      try {
        await client.query(
          `INSERT INTO audit_logs (company_id, entity_type, entity_id, action, actor_user_id, metadata, created_at)
           VALUES ($1, 'sales_quotation', NULL, 'bulk_expire', NULL, $2::jsonb, NOW())`,
          [
            companyId,
            JSON.stringify({
              job: 'salesQuotationExpiryJob',
              expired_count: updatedCount,
              run_at: new Date().toISOString(),
            }),
          ]
        );
      } catch (auditErr) {
        // لا نفشل المهمة بسبب فشل تدقيق
        console.warn('[salesQuotationExpiryJob] audit insert failed:', auditErr.message);
      }
    }

    await client.query('COMMIT');
    return updatedCount;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
}

/**
 * تنفيذ المهمة على كل الشركات
 * @returns {Promise<{ companies: number, total_expired: number, errors: number }>}
 */
async function runOnce() {
  if (isRunning) {
    console.warn('[salesQuotationExpiryJob] already running — skipped');
    return { companies: 0, total_expired: 0, errors: 0, skipped: true };
  }
  isRunning = true;

  const startedAt = Date.now();
  let companiesProcessed = 0;
  let totalExpired = 0;
  let errors = 0;

  try {
    // جلب الشركات التي لديها عروض قابلة للانتهاء فقط (كفاءة)
    const { rows: companies } = await pool.query(
      `SELECT DISTINCT company_id
         FROM sales_quotations
        WHERE status IN ('draft', 'approved', 'sent', 'accepted')
          AND valid_until < CURRENT_DATE
          AND converted_sales_order_id IS NULL`
    );

    for (const { company_id } of companies) {
      companiesProcessed += 1;
      try {
        const count = await expireForCompany(company_id);
        totalExpired += count;
        if (count > 0) {
          console.log(
            `[salesQuotationExpiryJob] company=${company_id} → expired ${count} quotation(s)`
          );
        }
      } catch (err) {
        errors += 1;
        console.error(
          `[salesQuotationExpiryJob] company=${company_id} failed:`,
          err.message
        );
      }
    }

    const duration = Date.now() - startedAt;
    console.log(
      `[salesQuotationExpiryJob] done in ${duration}ms — ` +
      `companies=${companiesProcessed} expired=${totalExpired} errors=${errors}`
    );

    return { companies: companiesProcessed, total_expired: totalExpired, errors };
  } finally {
    isRunning = false;
  }
}

/**
 * تشغيل المهمة كـ cron
 */
function start() {
  if (SQ_EXPIRY_DISABLED) {
    console.log('[salesQuotationExpiryJob] disabled via SQ_EXPIRY_DISABLED=1');
    return null;
  }

  if (!cron.validate(SQ_EXPIRY_CRON)) {
    console.error(
      `[salesQuotationExpiryJob] invalid cron expression "${SQ_EXPIRY_CRON}" — using default '0 2 * * *'`
    );
    return cron.schedule('0 2 * * *', () => {
      runOnce().catch((e) =>
        console.error('[salesQuotationExpiryJob] scheduled run failed:', e.message)
      );
    });
  }

  console.log(
    `[salesQuotationExpiryJob] scheduled with cron="${SQ_EXPIRY_CRON}" ` +
    `batch_size=${SQ_EXPIRY_BATCH_SIZE}`
  );

  return cron.schedule(SQ_EXPIRY_CRON, () => {
    runOnce().catch((e) =>
      console.error('[salesQuotationExpiryJob] scheduled run failed:', e.message)
    );
  });
}

module.exports = {
  start,
  runOnce,
  expireForCompany,
};