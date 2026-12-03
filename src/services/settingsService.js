// services/settingsService.js
const { pool } = require('../config/pool');
const { SETTINGS_SCHEMA } = require('./SETTINGS_SCHEMA');

// ═══════════════════════════════════════════════════════════════════════════
// Helpers
// ═══════════════════════════════════════════════════════════════════════════

const GROUP_BY_PREFIX = (key) => {
  const idx = key.indexOf('_');
  return idx > 0 ? key.substring(0, idx) : 'general';
};

/**
 * التحقق من قيمة إعداد واحد
 */
const validateSetting = (key, value) => {
  const rule = SETTINGS_SCHEMA[key];
  if (!rule) return { valid: false, error: `Unknown setting key: ${key}` };

  // nullable
  if (rule.nullable && value === null) return { valid: true };

  const t = rule.type;

  if (t === 'boolean') {
    if (typeof value !== 'boolean') {
      return { valid: false, error: `${key} must be boolean` };
    }
  } else if (t === 'number') {
    if (typeof value !== 'number' || isNaN(value)) {
      return { valid: false, error: `${key} must be a number` };
    }
    if (rule.min !== undefined && value < rule.min) {
      return { valid: false, error: `${key} must be >= ${rule.min}` };
    }
    if (rule.max !== undefined && value > rule.max) {
      return { valid: false, error: `${key} must be <= ${rule.max}` };
    }
  } else if (t === 'string') {
    if (typeof value !== 'string') {
      return { valid: false, error: `${key} must be a string` };
    }
    if (rule.maxLength && value.length > rule.maxLength) {
      return { valid: false, error: `${key} exceeds max length ${rule.maxLength}` };
    }
    if (rule.enum && !rule.enum.includes(value)) {
      return { valid: false, error: `${key} must be one of: ${rule.enum.join(', ')}` };
    }
    if (rule.pattern && !rule.pattern.test(value)) {
      return { valid: false, error: `${key} has invalid format` };
    }
  } else if (t === 'uuid') {
    if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
      return { valid: false, error: `${key} must be a valid UUID` };
    }
  } else if (t === 'array') {
    if (!Array.isArray(value)) {
      return { valid: false, error: `${key} must be an array` };
    }
    if (rule.itemType) {
      for (const item of value) {
        const itemType = typeof item;
        if (rule.itemType === 'string' && itemType !== 'string') {
          return { valid: false, error: `${key} items must be strings` };
        }
        if (rule.itemType === 'object' && (item === null || itemType !== 'object')) {
          return { valid: false, error: `${key} items must be objects` };
        }
      }
    }
  }

  return { valid: true };
};

// ═══════════════════════════════════════════════════════════════════════════
// CRUD
// ═══════════════════════════════════════════════════════════════════════════

const getAll = async (companyId, client = pool) => {
  const { rows } = await client.query(
    `SELECT key, value FROM settings WHERE company_id = $1 ORDER BY key`,
    [companyId]
  );
  const result = {};
  for (const row of rows) result[row.key] = row.value;
  return result;
};

/**
 * جلب إعداد واحد — alias لـ get للتوافق.
 */
const getOne = async (companyId, key, defaultValue = null, client = pool) => {
  const { rows } = await client.query(
    `SELECT value FROM settings WHERE company_id = $1 AND key = $2`,
    [companyId, key]
  );
  return rows[0] ? rows[0].value : defaultValue;
};

/**
 * جلب إعداد واحد (الاسم الأصلي — يبقى للتوافق).
 */
const get = getOne;

const getMany = async (companyId, keys, client = pool) => {
  const { rows } = await client.query(
    `SELECT key, value FROM settings WHERE company_id = $1 AND key = ANY($2::text[])`,
    [companyId, keys]
  );
  const result = {};
  for (const row of rows) result[row.key] = row.value;
  return result;
};

/**
 * تحديث إعداد واحد
 */
const set = async (companyId, key, value, client = pool) => {
  const check = validateSetting(key, value);
  if (!check.valid) {
    const err = new Error(check.error);
    err.statusCode = 400;
    throw err;
  }

  await client.query(
    `INSERT INTO settings (company_id, key, value)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (company_id, key)
     DO UPDATE SET value = EXCLUDED.value`,
    [companyId, key, JSON.stringify(value)]
  );
  return { key, value };
};

/**
 * تحديث دفعة — alias لـ updateMany.
 */
const setMany = async (companyId, entries, client = pool) => {
  const updates = {};
  for (const e of entries) updates[e.key] = e.value;
  return updateMany(companyId, updates, client);
};

/**
 * تحديث عدة إعدادات دفعة واحدة.
 */
const updateMany = async (companyId, updates, client = pool) => {
  const updated = [];
  const errors = [];

  for (const [key, value] of Object.entries(updates)) {
    const check = validateSetting(key, value);
    if (!check.valid) errors.push({ key, error: check.error });
  }

  if (errors.length > 0) return { updated: [], errors };

  for (const [key, value] of Object.entries(updates)) {
    await client.query(
      `INSERT INTO settings (company_id, key, value)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (company_id, key)
       DO UPDATE SET value = EXCLUDED.value`,
      [companyId, key, JSON.stringify(value)]
    );
    updated.push(key);
  }

  return { updated, errors: [] };
};

const remove = async (companyId, key, client = pool) => {
  const { rowCount } = await client.query(
    `DELETE FROM settings WHERE company_id = $1 AND key = $2`,
    [companyId, key]
  );
  return rowCount > 0;
};

const getGrouped = async (companyId) => {
  const flat = await getAll(companyId);
  const grouped = {};

  for (const [key, value] of Object.entries(flat)) {
    const group = GROUP_BY_PREFIX(key);
    if (!grouped[group]) grouped[group] = {};
    grouped[group][key] = value;
  }

  return grouped;
};

/**
 * تهيئة الإعدادات الافتراضية لشركة جديدة.
 */
const initDefaults = async (client, companyId, overrides = {}) => {
  const defaults = require('../data/defaultSettings');

  for (const item of defaults) {
    const value = overrides[item.key] !== undefined ? overrides[item.key] : item.value;

    await client.query(
      `INSERT INTO settings (company_id, key, value)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (company_id, key) DO NOTHING`,
      [companyId, item.key, JSON.stringify(value)]
    );
  }
};

/**
 * ⬇️ دالة مساعدة — تُستخدم من jobs HR
 * ترجع إعدادات HR المطلوبة مع قيم افتراضية آمنة.
 */
const getHRJobSettings = async (companyId, client = pool) => {
  const keys = [
    'hr_attendance_auto_absent',
    'hr_attendance_auto_absent_time',
    'hr_weekend_days',
    'hr_payroll_auto_calculate',
    'hr_payroll_auto_post_journal',
    'hr_payroll_payment_day',
    'hr_leave_balance_auto_reset',
    'hr_leave_balance_reset_month',
    'hr_leave_balance_reset_day',
    'hr_leave_balance_reset_hour',
    'hr_leave_balance_carry_over',
  ];

  const raw = await getMany(companyId, keys, client);

  return {
    attendance: {
      autoAbsent:     raw.hr_attendance_auto_absent ?? true,
      autoAbsentTime: raw.hr_attendance_auto_absent_time ?? '23:59',
      weekendDays:    Array.isArray(raw.hr_weekend_days) ? raw.hr_weekend_days : ['friday'],
    },
    payroll: {
      autoCalculate: raw.hr_payroll_auto_calculate ?? false,
      autoPost:      raw.hr_payroll_auto_post_journal ?? false,
      paymentDay:    Number(raw.hr_payroll_payment_day ?? 25),
    },
    leaveBalance: {
      autoReset:  raw.hr_leave_balance_auto_reset ?? true,
      resetMonth: Math.min(Math.max(Number(raw.hr_leave_balance_reset_month ?? 1), 1), 12),
      resetDay:   Math.min(Math.max(Number(raw.hr_leave_balance_reset_day ?? 1), 1), 28),
      resetHour:  Math.min(Math.max(Number(raw.hr_leave_balance_reset_hour ?? 0), 0), 23),
      carryOver:  raw.hr_leave_balance_carry_over ?? true,
    },
  };
};

module.exports = {
  SETTINGS_SCHEMA,
  validateSetting,
  getAll,
  get,
  getOne,
  getMany,
  set,
  setMany,
  updateMany,
  remove,
  getGrouped,
  initDefaults,
  getHRJobSettings,
};