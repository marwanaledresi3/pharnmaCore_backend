// jobs/serviceBillingJob.js
const cron = require('node-cron');
const { pool } = require('../config/pool');

const log = (msg) => console.log(`[serviceBillingJob][${new Date().toISOString()}] ${msg}`);

async function run() {
  // 1) تنبيه دفعات الفوترة الدورية المستحقة
  const { rows: dueRows } = await pool.query(
    `SELECT cbs.id AS schedule_id, cbs.company_id, cbs.installment_no,
            cbs.billing_date, cbs.total_amount, sc.contract_number, sc.title AS contract_title
       FROM contract_billing_schedules cbs
       JOIN service_contracts sc ON sc.id = cbs.contract_id
       JOIN company_modules cm ON cm.company_id = cbs.company_id AND cm.is_enabled = TRUE
       JOIN modules m ON m.id = cm.module_id AND m.code = 'services'
      WHERE cbs.status = 'scheduled'
        AND sc.status = 'active'
        AND cbs.billing_date <= CURRENT_DATE`
  );

  let notified = 0;
  for (const row of dueRows) {
    const uniqueKey = `srv_billing_due_${row.schedule_id}`;
    const res = await pool.query(
      `INSERT INTO notifications (
         company_id, type, title, message, metadata,
         reference_type, reference_id, unique_key
       )
       VALUES ($1, 'service_billing_due', $2, $3, $4::jsonb, 'service_contract_billing', $5, $6)
       ON CONFLICT (company_id, unique_key) WHERE unique_key IS NOT NULL DO NOTHING`,
      [
        row.company_id,
        `استحقاق فوترة عقد خدمة ${row.contract_number}`,
        `الدفعة #${row.installment_no} لعقد "${row.contract_title}" مستحقة بتاريخ ${row.billing_date} بمبلغ ${row.total_amount}`,
        JSON.stringify({ schedule_id: row.schedule_id, contract_number: row.contract_number, installment_no: row.installment_no, total_amount: row.total_amount }),
        row.schedule_id,
        uniqueKey,
      ]
    );
    notified += res.rowCount;
  }

  // 2) تنبيه عقود الخدمات القريبة من الانتهاء (حسب alerts_contract_expiry_days)
  const { rows: expRows } = await pool.query(
    `SELECT sc.id, sc.company_id, sc.contract_number, sc.title, sc.end_date,
            COALESCE((SELECT (s.value)::int FROM settings s WHERE s.company_id = sc.company_id AND s.key = 'alerts_contract_expiry_days'), 30) AS warn_days
       FROM service_contracts sc
       JOIN company_modules cm ON cm.company_id = sc.company_id AND cm.is_enabled = TRUE
       JOIN modules m ON m.id = cm.module_id AND m.code = 'services'
      WHERE sc.status = 'active'
        AND sc.end_date >= CURRENT_DATE`
  );

  for (const c of expRows) {
    const daysLeft = Math.ceil((new Date(c.end_date) - new Date()) / 86400000);
    if (daysLeft <= c.warn_days) {
      const res = await pool.query(
        `INSERT INTO notifications (company_id, type, title, message, metadata, reference_type, reference_id, unique_key)
         VALUES ($1, 'service_contract_expiry', $2, $3, $4::jsonb, 'service_contract', $5, $6)
         ON CONFLICT (company_id, unique_key) WHERE unique_key IS NOT NULL DO NOTHING`,
        [
          c.company_id,
          `قرب انتهاء عقد خدمة ${c.contract_number}`,
          `عقد "${c.title}" ينتهي خلال ${daysLeft} يوم (${c.end_date})`,
          JSON.stringify({ contract_id: c.id, end_date: c.end_date, days_left: daysLeft }),
          c.id,
          `srv_contract_exp_${c.id}_${new Date().toISOString().slice(0, 7)}`,
        ]
      );
      notified += res.rowCount;
    }
  }

  return { checked: dueRows.length, notified };
}

let cronTask = null;
const start = () => {
  if (cronTask) return;
  cronTask = cron.schedule(
    '30 8 * * *',
    async () => {
      try {
        const r = await run();
        log(`checked=${r.checked}, notified=${r.notified}`);
      } catch (err) {
        log(`error: ${err.message}`);
      }
    },
    { timezone: process.env.TZ || 'Asia/Aden' }
  );
  log('✅ scheduler بدأ — 30 8 * * * (يومياً 08:30)');
};

const stop = () => {
  if (cronTask) {
    cronTask.stop();
    cronTask = null;
  }
};

module.exports = { run, start, stop };