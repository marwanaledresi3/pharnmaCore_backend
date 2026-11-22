// services/treasury/treasuryHelper.js
const crypto = require('crypto');
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const settingsService = require('../settingsService');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function paginate(page = 1, limit = 20, max = 100) {
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), max);
  const safePage = Math.max(Number(page) || 1, 1);
  return { page: safePage, limit: safeLimit, offset: (safePage - 1) * safeLimit };
}

/**
 * تهيئة سياق الشركة والمستخدم داخل المعاملة لتفعيل RLS و audit_trigger()
 */
async function setTenantContext(client, companyId, userId = null) {
  await client.query(
    `SELECT set_config('app.company_id', $1, true),
            set_config('app.user_id', $2, true)`,
    [String(companyId), userId ? String(userId) : '']
  );
}

/**
 * تنفيذ عملية كتابة داخل Transaction مع RLS + ROLLBACK آمن
 */
async function withTenantTx(companyId, userId, fn) {
  const client = await pool.connect();
  let started = false;
  try {
    await client.query('BEGIN');
    started = true;
    await setTenantContext(client, companyId, userId);
    const result = await fn(client);
    await client.query('COMMIT');
    started = false;
    return result;
  } catch (err) {
    if (started) {
      try { await client.query('ROLLBACK'); }
      catch (e) { console.error('[treasuryHelper.withTenantTx] ROLLBACK failed:', e.message); }
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * تنفيذ قراءة داخل Read-Only Transaction مع تمرير app.company_id لسياسات RLS
 */
async function withTenantRead(companyId, fn) {
  const client = await pool.connect();
  let started = false;
  try {
    await client.query('BEGIN READ ONLY');
    started = true;
    await setTenantContext(client, companyId, null);
    const result = await fn(client);
    await client.query('COMMIT');
    started = false;
    return result;
  } catch (err) {
    if (started) {
      try { await client.query('ROLLBACK'); } catch (_) {}
    }
    throw err;
  } finally {
    client.release();
  }
}

/**
 * توليد رقم مستند تسلسلي آمن عبر company_sequences وإعدادات الشركة
 */
async function nextDocumentNumber(client, companyId, seqName, settingKey, defaultPrefix) {
  const prefix = await settingsService.get(companyId, settingKey, defaultPrefix, client);
  const padding = Number(await settingsService.get(companyId, 'numbering_padding', 5, client)) || 5;

  const seqRes = await client.query(
    `INSERT INTO company_sequences (company_id, seq_name, next_value)
     VALUES ($1, $2, 1)
     ON CONFLICT (company_id, seq_name)
     DO UPDATE SET next_value = company_sequences.next_value + 1
     RETURNING next_value`,
    [companyId, seqName]
  );

  const num = String(seqRes.rows[0].next_value).padStart(padding, '0');
  const year = new Date().getUTCFullYear();
  return `${prefix}${year}-${num}`;
}

/**
 * جلب حساب محاسبي من الإعدادات أو عبر الكود مع إنشائه عبر fn_ensure_account إذا لزم
 */
async function resolveOrEnsureAccount(client, companyId, {
  settingKey = null,
  code,
  name,
  accountType = 'asset',
  parentCode = null,
}) {
  if (settingKey) {
    const settingVal = await settingsService.get(companyId, settingKey, null, client);
    if (settingVal) {
      const check = await client.query(
        `SELECT id FROM chart_of_accounts
         WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [settingVal, companyId]
      );
      if (check.rowCount) return check.rows[0].id;
    }
  }

  const existing = await client.query(
    `SELECT id, is_active FROM chart_of_accounts
     WHERE company_id = $1 AND code = $2
     LIMIT 1`,
    [companyId, code]
  );

  if (existing.rowCount) {
    if (!existing.rows[0].is_active) {
      throw new ApiError(400, `الحساب المحاسبي ${code} (${name}) غير نشط`);
    }
    return existing.rows[0].id;
  }

  const ensured = await client.query(
    `SELECT public.fn_ensure_account($1, $2, $3, $4, $5) AS id`,
    [companyId, code, name, accountType, parentCode]
  );
  return ensured.rows[0].id;
}

async function todayDb(client) {
  const r = await client.query(`SELECT CURRENT_DATE::text AS d`);
  return r.rows[0].d;
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

module.exports = {
  round2,
  paginate,
  setTenantContext,
  withTenantTx,
  withTenantRead,
  nextDocumentNumber,
  resolveOrEnsureAccount,
  todayDb,
  sha256,
};