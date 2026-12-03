// services/companyBootstrapService.js
const { pool } = require('../config/pool');
const Account = require('../models/Account');
const Role = require('../models/Role');
const CashRegister = require('../models/CashRegister');
const defaultAccounts = require('../data/defaultChartOfAccounts');
const defaultRoles = require('../data/defaultRoles');
const settingsService = require('./settingsService');
const { STEP_KEYS } = require('./companyProvisioningService');

// ═══════════════════════════════════════════════════════════════════════════
// 1) دوال الخطوات الفردية (كل واحدة idempotentة)
// ═══════════════════════════════════════════════════════════════════════════

/**
 * الخطوة 1: شجرة الحسابات
 * idempotentة عبر Account.createOrGet (ON CONFLICT + fallback SELECT)
 */
const stepChartOfAccounts = async (client, companyId, options = {}) => {
  const codeToId = {};

  const sorted = [...defaultAccounts].sort((a, b) => {
    const depthA = a.parent === null ? 0 : 1;
    const depthB = b.parent === null ? 0 : 1;
    return depthA - depthB;
  });

  for (const acc of sorted) {
    const parentId = acc.parent ? codeToId[acc.parent] : null;

    if (acc.parent && !parentId) {
      throw new Error(
        `Parent account ${acc.parent} not found for account ${acc.code}`
      );
    }

    const account = await Account.createOrGet(client, companyId, {
      code: acc.code,
      name: acc.name,
      account_type: acc.type,
      parent_id: parentId,
    });

    codeToId[acc.code] = account.id;
  }

  return { accounts_count: Object.keys(codeToId).length };
};

/**
 * الخطوة 2: الصندوق الرئيسي
 * idempotentة: تتحقق من is_default قبل الإنشاء
 */
const stepCashRegister = async (client, companyId, options = {}) => {
  const existing = await client.query(
    `SELECT id, name, code, account_id FROM cash_registers
     WHERE company_id = $1 AND is_default = TRUE
     LIMIT 1`,
    [companyId]
  );
  if (existing.rowCount) {
    return { cash_register_id: existing.rows[0].id, created: false };
  }

  const created = await CashRegister.create(client, companyId, {
    name: 'الصندوق الرئيسي',
    code: 'CASH-01',
    currency_id: options.defaultCurrencyId || null,
    responsible_user_id: options.createdBy || null,
    is_default: true,
    notes: 'الصندوق النقدي الافتراضي للشركة',
  });

  return { cash_register_id: created.id, created: true };
};

/**
 * الخطوة 3: الضريبة الافتراضية
 */
const stepTaxRates = async (client, companyId) => {
  await client.query(
    `INSERT INTO tax_rates (company_id, name, rate, is_default, is_active)
     VALUES ($1, 'VAT 15%', 15.00, TRUE, TRUE)
     ON CONFLICT (company_id, name) DO NOTHING`,
    [companyId]
  );
  return { created: true };
};

/**
 * الخطوة 4: المستودع الرئيسي
 */
const stepWarehouses = async (client, companyId) => {
  await client.query(
    `INSERT INTO warehouses (company_id, name, location, warehouse_type, is_active)
     VALUES ($1, 'المستودع الرئيسي', NULL, 'main', TRUE)
     ON CONFLICT (company_id, name) DO NOTHING`,
    [companyId]
  );
  return { created: true };
};

/**
 * الخطوة 5: مركز التكلفة الرئيسي
 * idempotentة: ON CONFLICT على (company_id, code) أو (company_id, name)
 * نعتمد على أي قيد موجود — الأفضل إضافة unique constraint صريح
 */
const stepCostCenters = async (client, companyId) => {
  const existing = await client.query(
    `SELECT id FROM cost_centers WHERE company_id = $1 AND code = 'CC-MAIN' LIMIT 1`,
    [companyId]
  );
  if (existing.rowCount) {
    return { cost_center_id: existing.rows[0].id, created: false };
  }

  const inserted = await client.query(
    `INSERT INTO cost_centers (company_id, code, name, is_active)
     VALUES ($1, 'CC-MAIN', 'مركز التكلفة الرئيسي', TRUE)
     RETURNING id`,
    [companyId]
  );
  return { cost_center_id: inserted.rows[0].id, created: true };
};

/**
 * الخطوة 6: الأدوار والصلاحيات
 * idempotentة عبر Role.findOrCreate + ON CONFLICT على role_permissions
 */
const stepRolesAndPermissions = async (client, companyId) => {
  const createdRoles = {};

  for (const roleDef of defaultRoles) {
    const role = await Role.findOrCreate(client, companyId, {
      name: roleDef.name,
      description: roleDef.description,
      is_system: roleDef.is_system,
    });
    createdRoles[roleDef.name] = role;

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

  return {
    roles_count: Object.keys(createdRoles).length,
    role_ids: Object.fromEntries(
      Object.entries(createdRoles).map(([name, r]) => [name, r.id])
    ),
  };
};

/**
 * الخطوة 7: إعدادات الشركة
 * idempotentة عبر settingsService.initDefaults (ON CONFLICT DO NOTHING)
 */
const stepCompanySettings = async (client, companyId, options = {}) => {
  await settingsService.initDefaults(client, companyId, {
    default_currency: options.defaultCurrencyId || null,
  });
  return { created: true };
};

/**
 * الخطوة 8: النشاط التجاري والوحدات
 * idempotentة عبر:
 *   - ON CONFLICT (company_id, industry_id) في company_industries
 *   - fn_apply_industry_presets (ON CONFLICT DO UPDATE ... WHERE is_enabled=false)
 *   - fn_apply_industry_template_to_profile (تتحقق من onboarding_status)
 */
const stepIndustryAndModules = async (client, companyId, options = {}) => {
  const industryIds = new Set(
    Array.isArray(options.industryIds) ? options.industryIds.filter(Boolean) : []
  );
  let primaryIndustryId = options.industryId || null;
  const fallbackCode = options.industryCode || 'commercial';

  if (!primaryIndustryId) {
    const indRes = await client.query(
      `SELECT id FROM industries WHERE code = $1 AND is_active = TRUE LIMIT 1`,
      [fallbackCode]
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

  await client.query(
    `SELECT public.fn_apply_industry_template_to_profile($1, $2, $3, FALSE)`,
    [companyId, primaryIndustryId, fallbackCode]
  );

  return { primary_industry_id: primaryIndustryId, industries_count: industryIds.size };
};

/**
 * الخطوة 9: السنة المالية
 * idempotentة: تتحقق قبل الإنشاء
 */
const stepFiscalYear = async (client, companyId) => {
  const currentYear = new Date().getUTCFullYear();
  const code = `FY-${currentYear}`;

  const exists = await client.query(
    `SELECT 1 FROM fiscal_years WHERE company_id = $1 AND code = $2 LIMIT 1`,
    [companyId, code]
  );

  if (exists.rowCount) {
    return { fiscal_year_code: code, created: false };
  }

  await client.query(
    `SELECT public.fn_create_fiscal_year_with_periods($1, $2)`,
    [companyId, currentYear]
  );
  return { fiscal_year_code: code, created: true };
};

/**
 * الخطوة 10: إسناد Owner + تفعيل الشركة
 * ⚠️ هذه الخطوة تحتاج ownerUserId — يُمرَّر عبر options.createdBy
 * idempotentة: ON CONFLICT على user_roles، و UPDATE companies idempotent
 */
const stepAssignOwner = async (client, companyId, options = {}) => {
  const ownerUserId = options.createdBy;
  if (!ownerUserId) {
    throw new Error('assign_owner: options.createdBy (owner user id) is required');
  }

  // 1) جلب دور Owner (يجب أن يكون موجوداً من الخطوة 6)
  const ownerRole = await client.query(
    `SELECT id FROM roles WHERE company_id = $1 AND name = 'Owner' LIMIT 1`,
    [companyId]
  );
  if (!ownerRole.rowCount) {
    throw new Error('assign_owner: Owner role not found — step 6 must run first');
  }
  const ownerRoleId = ownerRole.rows[0].id;

  // 2) إسناد الدور (idempotent)
  await client.query(
    `INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)
     ON CONFLICT DO NOTHING`,
    [ownerUserId, ownerRoleId]
  );

  // 3) تفعيل الشركة (idempotent — UPDATE بنفس القيمة لا يضر)
  // ملاحظة: is_active على الشركة قد يكون TRUE افتراضياً.
  // نستخدمه فقط كإشارة "جاهزة للعمل".
  await client.query(
    `UPDATE companies SET is_active = TRUE, updated_at = NOW() WHERE id = $1`,
    [companyId]
  );

  return { owner_role_id: ownerRoleId, owner_user_id: ownerUserId, activated: true };
};

// ═══════════════════════════════════════════════════════════════════════════
// 2) STEP_HANDLERS — ربط step key بالدالة
// ═══════════════════════════════════════════════════════════════════════════

const STEP_HANDLERS = {
  chart_of_accounts:     stepChartOfAccounts,
  cash_register:         stepCashRegister,
  tax_rates:             stepTaxRates,
  warehouses:            stepWarehouses,
  cost_centers:          stepCostCenters,
  roles_and_permissions: stepRolesAndPermissions,
  company_settings:      stepCompanySettings,
  industry_and_modules:  stepIndustryAndModules,
  fiscal_year:           stepFiscalYear,
  assign_owner:          stepAssignOwner,
   crm_stages: stepCrmStages,
  crm_settings: stepCrmSettings,
  budgeting_settings: stepBudgetingSettings,
  pos_settings: stepPosSettings,
};

// ═══════════════════════════════════════════════════════════════════════════
// 3) runStep — نقطة الدخول الموحدة للـ Worker
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ينفذ خطوة واحدة داخل transaction خارجية.
 * الـ Worker هو المسؤول عن فتح/إغلاق الـ transaction وتسجيل النتيجة.
 *
 * @param {string} stepKey
 * @param {Object} client - pg client داخل transaction
 * @param {string} companyId
 * @param {Object} options - { createdBy, defaultCurrencyId, industryId, industryCode, industryIds }
 * @returns {Promise<Object>} نتيجة الخطوة (للتدقيق)
 */
const runStep = async (stepKey, client, companyId, options = {}) => {
  const handler = STEP_HANDLERS[stepKey];
  if (!handler) {
    throw new Error(`Unknown provisioning step: ${stepKey}`);
  }
  return handler(client, companyId, options);
};

// ═══════════════════════════════════════════════════════════════════════════
// 4) bootstrap — Wrapper للتوافق مع الكود القديم
// ═══════════════════════════════════════════════════════════════════════════

/**
 * ⚠️ للتوافق فقط. لا تستخدمها في التسجيل الجديد.
 * تنفذ كل الخطوات بالتتابع داخل نفس الـ transaction.
 *
 * @deprecated استخدم runStep + Worker بدلاً منها
 */
const bootstrap = async (client, companyId, options = {}) => {
  const results = {};
  for (const stepKey of STEP_KEYS) {
    results[stepKey] = await runStep(stepKey, client, companyId, options);
  }
  return {
    accountIds: results.chart_of_accounts,
    defaultCashRegister: results.cash_register,
    roles: results.roles_and_permissions.role_ids,
    results,
  };
};

// ═══════════════════════════════════════════════════════════════
// CRM Stages
// ═══════════════════════════════════════════════════════════════
const stepCrmStages = async (client, companyId) => {
  const stages = [
    { name: 'تأهيل أولي',   order: 1, probability: 10,  color: '#94a3b8' },
    { name: 'احتياج مؤكد',  order: 2, probability: 25,  color: '#3b82f6' },
    { name: 'عرض سعر مرسل', order: 3, probability: 50,  color: '#f59e0b' },
    { name: 'تفاوض',        order: 4, probability: 70,  color: '#8b5cf6' },
    { name: 'قرار نهائي',   order: 5, probability: 90,  color: '#10b981' },
    { name: 'تم الفوز',     order: 6, probability: 100, color: '#22c55e', is_won: true },
    { name: 'تم الخسارة',   order: 7, probability: 0,   color: '#ef4444', is_lost: true },
  ];

  for (const stage of stages) {
    await client.query(
      `INSERT INTO opportunity_stages (
         company_id, stage_name, stage_order, probability_percentage,
         is_won_stage, is_lost_stage, color, is_active
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, true)
       ON CONFLICT (company_id, stage_order) DO NOTHING`,
      [
        companyId,
        stage.name,
        stage.order,
        stage.probability,
        stage.is_won || false,
        stage.is_lost || false,
        stage.color,
      ]
    );
  }

  return { created: true };
};

// ═══════════════════════════════════════════════════════════════
// CRM Settings
// ═══════════════════════════════════════════════════════════════
const stepCrmSettings = async (client, companyId) => {
  const settings = [
    ['crm_enabled', false],
    ['crm_default_lead_source', 'website'],
    ['crm_lead_auto_assignment', true],
    ['crm_lead_score_enabled', true],
    ['crm_lead_score_hot_threshold', 80],
    ['crm_lead_score_warm_threshold', 50],
    ['crm_lead_score_cold_threshold', 20],
    ['crm_opportunity_auto_close_days', 90],
    ['crm_activity_reminder_enabled', true],
    ['crm_activity_reminder_minutes_before', 30],
    ['crm_follow_up_default_days', 7],
    ['crm_convert_lead_auto_create_customer', true],
    ['crm_duplicate_detection_enabled', true],
    ['crm_numbering_lead_prefix', 'LD-'],
    ['crm_numbering_opportunity_prefix', 'OPP-'],
    ['crm_lost_reason_required', true],
  ];

  for (const [key, value] of settings) {
    await client.query(
      `INSERT INTO settings (company_id, key, value)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (company_id, key) DO NOTHING`,
      [companyId, key, JSON.stringify(value)]
    );
  }

  return { created: true };
};

// ═══════════════════════════════════════════════════════════════
// Budgeting Settings
// ═══════════════════════════════════════════════════════════════
const stepBudgetingSettings = async (client, companyId) => {
  const settings = [
    ['budgeting_enabled', false],
    ['budgeting_fiscal_year_required', true],
    ['budgeting_default_period_type', 'annual'],
    ['budgeting_distribution_method', 'equal'],
    ['budgeting_allow_negative_variance', false],
    ['budgeting_variance_alert_threshold', 90],
    ['budgeting_variance_block_threshold', 100],
    ['budgeting_require_approval', true],
    ['budgeting_copy_from_previous', true],
    ['budgeting_numbering_prefix', 'BDG-'],
  ];

  for (const [key, value] of settings) {
    await client.query(
      `INSERT INTO settings (company_id, key, value)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (company_id, key) DO NOTHING`,
      [companyId, key, JSON.stringify(value)]
    );
  }

  return { created: true };
};

// ═══════════════════════════════════════════════════════════════
// POS Settings
// ═══════════════════════════════════════════════════════════════
const stepPosSettings = async (client, companyId) => {
  const settings = [
    ['pos_enabled', false],
    ['pos_require_shift', true],
    ['pos_allowed_payment_methods', ['cash', 'card', 'wallet']],
    ['pos_default_payment_method', 'cash'],
    ['pos_allow_mixed_payment', true],
    ['pos_print_receipt_auto', true],
    ['pos_allow_returns', true],
    ['pos_return_within_days', 14],
    ['pos_max_discount_rate', 20],
    ['pos_discount_require_approval_above', 10],
    ['pos_numbering_prefix', 'POS-'],
    ['pos_session_numbering_prefix', 'SES-'],
    ['pos_barcode_search_enabled', true],
    ['pos_promotions_enabled', true],
    ['pos_drawer_variance_tolerance', 5],
  ];

  for (const [key, value] of settings) {
    await client.query(
      `INSERT INTO settings (company_id, key, value)
       VALUES ($1, $2, $3::jsonb)
       ON CONFLICT (company_id, key) DO NOTHING`,
      [companyId, key, JSON.stringify(value)]
    );
  }

  return { created: true };
};

// ═══════════════════════════════════════════════════════════════════════════
// Exports
// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  runStep,
  bootstrap,
  STEP_HANDLERS,
  // تصدير الدوال الفردية للاختبار
  _steps: {
    stepChartOfAccounts,
    stepCashRegister,
    stepTaxRates,
    stepWarehouses,
    stepCostCenters,
    stepRolesAndPermissions,
    stepCompanySettings,
    stepIndustryAndModules,
    stepFiscalYear,
    stepAssignOwner,
    stepCrmStages,
  },
};