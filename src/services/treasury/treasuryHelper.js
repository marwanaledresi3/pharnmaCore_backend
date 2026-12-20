// services/treasury/treasuryHelper.js
const crypto = require('crypto');
const { pool } = require('../../config/pool');
const ApiError = require('../../errors/ApiError');
const settingsService = require('../settingsService');
const { resolveAccount } = require('../accountResolver');

const warnedLegacyCalls = new Set();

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
  if (!companyId) {
    throw new ApiError(400, 'companyId is required to set tenant context');
  }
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
  let destroyClient = false;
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
      try {
        await client.query('ROLLBACK');
      } catch (e) {
        destroyClient = true;
        console.error('[treasuryHelper.withTenantTx] ROLLBACK failed:', e.message);
      }
    }
    throw err;
  } finally {
    client.release(destroyClient);
  }
}

/**
 * تنفيذ قراءة داخل Read-Only Transaction مع تمرير app.company_id لسياسات RLS
 */
async function withTenantRead(companyId, fn) {
  const client = await pool.connect();
  let started = false;
  let destroyClient = false;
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
      try {
        await client.query('ROLLBACK');
      } catch (e) {
        destroyClient = true;
        console.error('[treasuryHelper.withTenantRead] ROLLBACK failed:', e.message);
      }
    }
    throw err;
  } finally {
    client.release(destroyClient);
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
 * @deprecated استخدم services/accountResolver (resolveAccount / resolveAccountsByRoles) مباشرة.
 * جسر توافق مؤقت للملفات القديمة حتى يكتمل ترحيلها.
 */
async function resolveOrEnsureAccount(client, companyId, {
  roleKey = null,
  settingKey = null,
  code = null,
  name = null,
  accountType = 'asset',
  parentCode = null,
  allowEnsure = false,
} = {}) {
  const warnKey = `${roleKey || ''}|${settingKey || ''}|${code || ''}`;
  if (process.env.NODE_ENV !== 'production' && !warnedLegacyCalls.has(warnKey)) {
    warnedLegacyCalls.add(warnKey);
    console.warn(
      `[deprecated] resolveOrEnsureAccount called (${warnKey}); migrate to services/accountResolver`
    );
  }

  if (roleKey) {
    return resolveAccount(client, companyId, roleKey);
  }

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

  if (code) {
    const existing = await client.query(
      `SELECT id, is_active FROM chart_of_accounts
       WHERE company_id = $1 AND code = $2
       LIMIT 1`,
      [companyId, code]
    );

    if (existing.rowCount) {
      if (!existing.rows[0].is_active) {
        throw new ApiError(400, `الحساب المحاسبي ${code} (${name || code}) غير نشط`);
      }
      return existing.rows[0].id;
    }
  }

  if (allowEnsure && code) {
    const ensured = await client.query(
      `SELECT public.fn_ensure_account($1, $2, $3, $4, $5) AS id`,
      [companyId, code, name || code, accountType, parentCode]
    );
    return ensured.rows[0].id;
  }

  throw new ApiError(
    400,
    `تعذر حل الحساب المحاسبي (roleKey=${roleKey || '-'}, settingKey=${settingKey || '-'}, code=${code || '-'})`
  );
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