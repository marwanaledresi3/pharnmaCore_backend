// services/companyBootstrapService.js
const { pool } = require('../config/pool');
const Account = require('../models/Account');
const Role = require('../models/Role');
const CashRegister = require('../models/CashRegister');
const defaultAccounts = require('../data/defaultChartOfAccounts');
const defaultRoles = require('../data/defaultRoles');
const settingsService = require('./settingsService');

/**
 * ينشئ كل الأساسيات لشركة جديدة داخل transaction موجودة
 * @param {Object} client - عميل PostgreSQL (من نفس الـ transaction)
 * @param {string} companyId
 * @param {Object} options - { defaultCurrencyId, createdBy }
 */
const bootstrap = async (client, companyId, options = {}) => {
  // 1) شجرة الحسابات
  const accountIds = await createDefaultChartOfAccounts(client, companyId);

  // 2) الصندوق النقدي الافتراضي (مرتبط بحساب فرعي تحت 1111)
  const defaultCashRegister = await createDefaultCashRegister(client, companyId, options);

  // 3) الضريبة الافتراضية (VAT 15%)
  await createDefaultTaxRate(client, companyId);

  // 4) المستودع الرئيسي
  await createDefaultWarehouse(client, companyId);

  // 5) مركز التكلفة الافتراضي
  await createDefaultCostCenter(client, companyId);

  // 6) الأدوار الافتراضية
  const roles = await createDefaultRoles(client, companyId);

  // 7) إعدادات الشركة
  await createDefaultSettings(client, companyId, options);

  return { accountIds, defaultCashRegister, roles };
};

/**
 * إنشاء شجرة الحسابات بالترتيب الهرمي (الأب قبل الابن)
 */
const createDefaultChartOfAccounts = async (client, companyId) => {
  const codeToId = {};

  // ترتيب الحسابات الرئيسية قبل الحسابات الفرعية
  const sorted = [...defaultAccounts].sort((a, b) => {
    const depthA = a.parent === null ? 0 : 1;
    const depthB = b.parent === null ? 0 : 1;

    return depthA - depthB;
  });

  for (const acc of sorted) {
    // تحديد الحساب الأب
    const parentId = acc.parent
      ? codeToId[acc.parent]
      : null;

    if (acc.parent && !parentId) {
      throw new Error(
        `Parent account ${acc.parent} not found for account ${acc.code}`
      );
    }

    // إنشاء الحساب أو استرجاع الموجود
    const account = await Account.createOrGet(
      client,
      companyId,
      {
        code: acc.code,
        name: acc.name,
        account_type: acc.type,
        parent_id: parentId,
      }
    );

    // الاحتفاظ بمعرف الحساب لاستخدامه في الحسابات الفرعية
    codeToId[acc.code] = account.id;
  }

  return codeToId;
};

/**
 * الصندوق النقدي الافتراضي للشركة
 */
const createDefaultCashRegister = async (client, companyId, options = {}) => {
  const existing = await client.query(
    `SELECT id, name, code, account_id FROM cash_registers
     WHERE company_id = $1 AND is_default = TRUE
     LIMIT 1`,
    [companyId]
  );
  if (existing.rowCount) {
    return existing.rows[0];
  }

  return await CashRegister.create(client, companyId, {
    name: 'الصندوق الرئيسي',
    code: 'CASH-01',
    currency_id: options.defaultCurrencyId || null,
    responsible_user_id: options.createdBy || null,
    is_default: true,
    notes: 'الصندوق النقدي الافتراضي للشركة',
  });
};

/**
 * ضريبة القيمة المضافة الافتراضية 15%
 */
const createDefaultTaxRate = async (client, companyId) => {
  await client.query(
    `INSERT INTO tax_rates (company_id, name, rate, is_default, is_active)
     VALUES ($1, 'VAT 15%', 15.00, TRUE, TRUE)
     ON CONFLICT (company_id, name) DO NOTHING`,
    [companyId]
  );
};

/**
 * المستودع الرئيسي
 */
const createDefaultWarehouse = async (client, companyId) => {
  await client.query(
    `INSERT INTO warehouses (company_id, name, location, warehouse_type, is_active)
     VALUES ($1, 'المستودع الرئيسي', NULL, 'main', TRUE)
     ON CONFLICT (company_id, name) DO NOTHING`,
    [companyId]
  );
};

/**
 * مركز التكلفة الافتراضي للشركة
 */
const createDefaultCostCenter = async (client, companyId) => {
  await client.query(
    `INSERT INTO cost_centers (company_id, code, name, is_active)
     VALUES ($1, 'CC-MAIN', 'مركز التكلفة الرئيسي', TRUE)
     ON CONFLICT DO NOTHING`,
    [companyId]
  );
};

/**
 * الأدوار الافتراضية + إسناد الصلاحيات
 */
const createDefaultRoles = async (client, companyId) => {
  const createdRoles = {};

  for (const roleDef of defaultRoles) {
    const role = await Role.create(client, companyId, {
      name: roleDef.name,
      description: roleDef.description,
      is_system: roleDef.is_system,
    });
    createdRoles[roleDef.name] = role;

    // إسناد الصلاحيات
    if (roleDef.permissions === '*') {
      await Role.grantAllPermissions(client, role.id);
    } else if (roleDef.permissions.length) {
      const perms = await client.query(
        `SELECT id FROM permissions WHERE code = ANY($1::text[])`,
        [roleDef.permissions]
      );
      for (const p of perms.rows) {
        await client.query(
          `INSERT INTO role_permissions (role_id, permission_id) VALUES ($1, $2)
           ON CONFLICT DO NOTHING`,
          [role.id, p.id]
        );
      }
    }
  }

  return createdRoles;
};

/**
 * إعدادات الشركة الافتراضية
 */
const createDefaultSettings = async (client, companyId, options = {}) => {
  await settingsService.initDefaults(client, companyId, {
    default_currency: options.defaultCurrencyId || null,
  });
};
const setupDefaultIndustryAndModules = async (client, companyId, options = {}) => {
  const industryIds = new Set(Array.isArray(options.industryIds) ? options.industryIds.filter(Boolean) : []);
  let primaryIndustryId = options.industryId || null;

  if (!primaryIndustryId) {
    const code = options.industryCode || 'commercial';
    const indRes = await client.query(
      `SELECT id FROM industries WHERE code = $1 AND is_active = TRUE LIMIT 1`,
      [code]
    );
    primaryIndustryId = indRes.rows[0]?.id || null;
  }

  if (primaryIndustryId) {
    industryIds.add(primaryIndustryId);

    for (const indId of industryIds) {
      await client.query(
        `INSERT INTO company_industries (company_id, industry_id, is_primary, created_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (company_id, industry_id) DO NOTHING`,
        [companyId, indId, indId === primaryIndustryId, options.createdBy || null]
      );

      await client.query(
        `SELECT public.fn_apply_industry_presets($1, $2, $3)`,
        [companyId, indId, options.createdBy || null]
      );
    }
  }
};

const setupCurrentFiscalYear = async (client, companyId) => {
  const currentYear = new Date().getUTCFullYear();
  await client.query(
    `SELECT public.fn_create_fiscal_year_with_periods($1, $2)`,
    [companyId, currentYear]
  );
};
module.exports = { bootstrap };