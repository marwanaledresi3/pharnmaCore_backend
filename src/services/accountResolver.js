// services/accountResolver.js
const ApiError = require('../errors/ApiError');
const { pool } = require('../config/pool');

const ENTITY_CONFIG = Object.freeze({
  bank_account: {
    table: 'bank_accounts',
    columnsByRole: Object.freeze({
      DEFAULT: 'account_id',
      BANK_DEFAULT: 'account_id',
    }),
  },
  cash_register: {
    table: 'cash_registers',
    columnsByRole: Object.freeze({
      DEFAULT: 'account_id',
      CASH_MAIN: 'account_id',
    }),
  },
  product: {
    table: 'products',
    columnsByRole: Object.freeze({
      INVENTORY: 'inventory_account_id',
      COGS: 'cogs_account_id',
      SALES_REVENUE: 'revenue_account_id',
    }),
  },
  customer: {
    table: 'customers',
    columnsByRole: Object.freeze({
      ACCOUNTS_RECEIVABLE: 'account_id',
    }),
  },
  supplier: {
    table: 'suppliers',
    columnsByRole: Object.freeze({
      ACCOUNTS_PAYABLE: 'account_id',
    }),
  },
});

function getExecutor(client) {
  return client && typeof client.query === 'function' ? client : pool;
}

/**
 * يحل معرف الحساب بناءً على دور محاسبي، مع دعم الحسابات المخصصة للكيانات.
 *
 * @param {Object|null} client - pg client (أو null لاستخدام pool)
 * @param {string} companyId - معرف الشركة
 * @param {string} roleKey - مفتاح الدور المحاسبي (e.g., 'CASH_MAIN', 'ACCOUNTS_RECEIVABLE')
 * @param {Object|null} [entity] - { type, id }
 * @param {Object} [options] - { strictEntity?: boolean, allowMissing?: boolean }
 * @returns {Promise<string|null>} account_id
 */
async function resolveAccount(client, companyId, roleKey, entity = null, options = {}) {
  if (!companyId) {
    throw new ApiError(400, 'companyId is required to resolve account');
  }
  if (!roleKey) {
    throw new ApiError(400, 'roleKey is required to resolve account');
  }

  const executor = getExecutor(client);
  const { strictEntity = false, allowMissing = false } = options || {};

  // 1. التحقق من الحساب المخصص للكيان (إن وُجد)
  if (entity && entity.type && entity.id) {
    const cfg = ENTITY_CONFIG[entity.type];
    const columnName =
      cfg?.columnsByRole?.[roleKey] || cfg?.columnsByRole?.DEFAULT || null;

    if (cfg && columnName) {
      const res = await executor.query(
        `SELECT ${columnName} AS account_id
         FROM ${cfg.table}
         WHERE id = $1 AND company_id = $2 AND is_active = TRUE`,
        [entity.id, companyId]
      );

      const entityAccountId = res.rows[0]?.account_id;
      if (entityAccountId) {
        const accCheck = await executor.query(
          `SELECT id
           FROM chart_of_accounts a
           WHERE a.id = $1
             AND a.company_id = $2
             AND a.is_active = TRUE
             AND COALESCE(a.is_postable, TRUE) = TRUE
             AND NOT EXISTS (
               SELECT 1 FROM chart_of_accounts c
               WHERE c.parent_id = a.id AND c.company_id = a.company_id
             )`,
          [entityAccountId, companyId]
        );

        if (accCheck.rowCount) {
          return entityAccountId;
        }

        if (strictEntity) {
          throw new ApiError(
            400,
            `الحساب المخصص للكيان (${entity.type}) غير نشط أو غير قابل للترحيل للدور '${roleKey}'.`
          );
        }
      }
    }
  }

  // 2. Fallback إلى الربط العام للشركة عبر الدالة المحسوبة في قاعدة البيانات
  const res = await executor.query(
    `SELECT public.fn_resolve_account_role($1, $2) AS account_id`,
    [companyId, roleKey]
  );

  const resolvedId = res.rows[0]?.account_id || null;
  if (!resolvedId) {
    if (allowMissing) return null;
    throw new ApiError(
      400,
      `لا يوجد حساب محاسبي مربوط للدور '${roleKey}' في هذه الشركة، أو أن الحساب غير صالح للترحيل.`
    );
  }

  return resolvedId;
}

/**
 * يحل مجموعة من الأدوار المحاسبية دفعة واحدة.
 */
async function resolveAccountsByRoles(client, companyId, roleKeys, entity = null, options = {}) {
  const accounts = {};
  for (const roleKey of roleKeys) {
    accounts[roleKey] = await resolveAccount(client, companyId, roleKey, entity, options);
  }
  return accounts;
}

/**
 * يجلب جميع معرفات الحسابات في شجرة حساب معين (الحساب الرئيسي + جميع أبنائه).
 *
 * @param {Object|null} client
 * @param {string} companyId
 * @param {string} roleKey
 * @param {Object|null} [entity]
 * @param {Object} [options] - { allowMissing?: boolean }
 * @returns {Promise<string[]>}
 */
async function resolveAccountTreeIds(client, companyId, roleKey, entity = null, options = {}) {
  const executor = getExecutor(client);
  const { allowMissing = false } = options || {};

  const rootAccountId = await resolveAccount(executor, companyId, roleKey, entity, {
    allowMissing,
  });

  if (!rootAccountId) {
    return [];
  }

  const r = await executor.query(
    `WITH RECURSIVE tree AS (
       SELECT id, code, parent_id
       FROM chart_of_accounts
       WHERE id = $1 AND company_id = $2
       UNION ALL
       SELECT c.id, c.code, c.parent_id
       FROM chart_of_accounts c
       JOIN tree t ON c.parent_id = t.id
       WHERE c.company_id = $2
     )
     SELECT id, code
     FROM tree
     ORDER BY code ASC`,
    [rootAccountId, companyId]
  );

  return r.rows.map((row) => row.id);
}

/**
 * يجلب جميع معرفات الحسابات لعدة أدوار محاسبية دفعة واحدة.
 */
async function resolveAccountTreeIdsByRoles(client, companyId, roleKeys, options = {}) {
  const result = {};
  for (const roleKey of roleKeys) {
    result[roleKey] = await resolveAccountTreeIds(client, companyId, roleKey, null, options);
  }
  return result;
}

module.exports = {
  resolveAccount,
  resolveAccountsByRoles,
  resolveAccountTreeIds,
  resolveAccountTreeIdsByRoles,
};