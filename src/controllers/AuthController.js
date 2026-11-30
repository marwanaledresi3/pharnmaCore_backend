// controllers/AuthController.js
const { pool } = require('../config/pool');
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const { signToken } = require('../utils/jwt');
const passwordUtil = require('../utils/password');
const User = require('../models/User');
const Company = require('../models/Company');
const companyProvisioningService = require('../services/companyProvisioningService');

// ═══════════════════════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * يُصدر token محدود النطاق أثناء provisioning.
 * - scope: 'provisioning' — يمنع استخدام الـ API عدا مسارات الحالة.
 * - exp: '1h' — يكفي لإكمال التهيئة في الحالات الطبيعية.
 */
const signProvisioningToken = (userId, companyId) => {
  // signToken في utils/jwt.js لا يقبل options منفصلة،
  // لذا نستخدم jsonwebtoken مباشرة هنا لتحديد expiresIn مختلف.
  const jwt = require('jsonwebtoken');
  return jwt.sign(
    {
      sub: userId,
      company_id: companyId,
      scope: 'provisioning',
    },
    process.env.JWT_SECRET,
    { expiresIn: '1h' }
  );
};

/**
 * يُصدر token كامل بعد اكتمال التهيئة.
 */
const signFullToken = (userId, companyId) => {
  return signToken({ sub: userId, company_id: companyId });
};

/**
 * يقرأ حالة التهيئة للشركة.
 * null إذا لا توجد مهمة (شركة قديمة، قبل هذا النظام).
 */
const getProvisioningStatus = async (companyId, db = pool) => {
  if (!companyId) return null;
  const status = await companyProvisioningService.getJobStatus(companyId, db);
  return status ? status.status : null;
};

/**
 * يقرأ onboarding فقط إذا اكتملت التهيئة.
 * يُرجع null أثناء provisioning (لمنع عرض معالج Onboarding قبل الأوان).
 */
const getOnboardingSafe = async (db, companyId) => {
  if (!companyId) return null;
  const provisioning = await getProvisioningStatus(companyId, db);
  if (provisioning !== 'completed' && provisioning !== null) {
    // null تعني شركة قديمة بلا مهمة — نعتبرها مكتملة (توافق خلفي)
    return null;
  }
  return getOnboardingSummary(db, companyId);
};

async function getOnboardingSummary(db, companyId) {
  if (!companyId) return null;
  const { rows } = await db.query(
    `SELECT needs_onboarding, onboarding_status, current_step, completed_steps
     FROM public.fn_get_company_onboarding_state($1)`,
    [companyId]
  );
  return rows[0] || {
    needs_onboarding: true,
    onboarding_status: 'not_started',
    current_step: 1,
    completed_steps: [],
  };
}

// ═══════════════════════════════════════════════════════════════════════════
// REGISTER COMPANY — تسجيل سريع + جدولة التهيئة
// ═══════════════════════════════════════════════════════════════════════════

const registerCompany = asyncHandler(async (req, res) => {
  const { company, owner } = req.body;

  if (!company || !owner) {
    throw new ApiError(400, 'Both company and owner are required');
  }
  if (!company.currency_code) {
    throw new ApiError(400, 'company.currency_code is required');
  }
  if (!owner.email || !owner.password) {
    throw new ApiError(400, 'owner.email and owner.password are required');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1) التحقق من العملة (قبل أي شيء)
    const cur = await client.query(
      `SELECT id FROM currencies WHERE code = $1`,
      [company.currency_code.toUpperCase()]
    );
    if (!cur.rowCount) {
      throw new ApiError(400, `Currency ${company.currency_code} not found`);
    }
    const currencyId = cur.rows[0].id;

    // 2) التحقق من البريد (داخل transaction لتفادي race)
    const emailExists = await User.emailExists(owner.email, client);
    if (emailExists) {
      throw new ApiError(409, 'Email already registered');
    }

    // 3) إنشاء الشركة
    const newCompany = await Company.create(client, {
      name: company.name,
      name_en: company.name_english,
      currency_id: currencyId,
      tax_number: company.tax_number,
      address: company.address,
      logo_url: company.logo_url,
      email: company.email,
      phone: company.phone,
      default_markup_percentage: company.default_markup_percentage,
    });

    // 4) إنشاء المستخدم (بلا أدوار — ستُسند في assign_owner)
    const hash = await passwordUtil.hash(owner.password);
    const newUser = await User.createWithRoles(client, {
      company_id: newCompany.id,
      name: owner.name,
      email: owner.email,
      phone: owner.phone,
      password_hash: hash,
      user_type: 'internal',
      // role_ids: [] افتراضياً
    });

    // 5) جدولة التهيئة (داخل نفس transaction)
    const job = await companyProvisioningService.enqueueInitialJob(
      client,
      newCompany.id,
      {
        createdBy: newUser.id,
        defaultCurrencyId: currencyId,
        industryId: company.industry_id || req.body.industry_id || null,
        industryCode: company.industry_code || req.body.industry_code || 'commercial',
        industryIds: company.industry_ids || req.body.industry_ids || [],
      }
    );

    await client.query('COMMIT');

    // 6) إصدار provisioning token (بعد COMMIT — لأن التوقيع لا يحتاج DB)
    const token = signProvisioningToken(newUser.id, newCompany.id);

    res.status(201).json({
      success: true,
      data: {
        company: {
          id: newCompany.id,
          name: newCompany.name,
          name_en: newCompany.name_en,
          currency_id: newCompany.currency_id,
          default_markup_percentage: newCompany.default_markup_percentage,
          created_at: newCompany.created_at,
        },
        user: {
          id: newUser.id,
          company_id: newUser.company_id,
          name: newUser.name,
          email: newUser.email,
          phone: newUser.phone,
          user_type: newUser.user_type,
          is_active: newUser.is_active,
          created_at: newUser.created_at,
        },
        provisioning: {
          status: 'pending',
          job_id: job.job_id,
        },
        token,
      },
    });
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    client.release();
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// LOGIN — يحترم حالة التهيئة
// ═══════════════════════════════════════════════════════════════════════════

const login = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    throw new ApiError(400, 'email and password are required');
  }

  try {
    const user = await User.findByEmail(email);
    if (!user) throw new ApiError(401, 'Invalid credentials');
    if (!user.is_active) throw new ApiError(403, 'Account is inactive');

    const ok = await passwordUtil.compare(password, user.password_hash);
    if (!ok) throw new ApiError(401, 'Invalid credentials');

    await pool.query(`UPDATE users SET last_login = NOW() WHERE id = $1`, [user.id]);
    delete user.password_hash;

    // حالة التهيئة
    const provisioningStatus = await getProvisioningStatus(user.company_id);

    if (provisioningStatus && provisioningStatus !== 'completed') {
      // لم تكتمل التهيئة — أصدر provisioning token فقط
      const token = signProvisioningToken(user.id, user.company_id);
      return res.json({
        success: true,
        data: {
          user,
          onboarding: null,
          provisioning: {
            status: provisioningStatus,
          },
          token,
        },
      });
    }

    // التهيئة مكتملة (أو شركة قديمة بلا مهمة) — token كامل
    const onboarding = user.user_type === 'internal'
      ? await getOnboardingSafe(pool, user.company_id)
      : null;

    const token = signFullToken(user.id, user.company_id);
    res.json({
      success: true,
      data: {
        user,
        onboarding,
        provisioning: { status: 'completed' },
        token,
      },
    });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(500, 'Internal server error');
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// ME — يحترم حالة التهيئة
// ═══════════════════════════════════════════════════════════════════════════

const me = asyncHandler(async (req, res) => {
  const user = await User.findByIdWithRoles(req.user.id);
  if (!user) throw new ApiError(404, 'User not found');

  const provisioningStatus = await getProvisioningStatus(user.company_id);

  // 1) حالة provisioning — نسخة مختصرة
  if (provisioningStatus && provisioningStatus !== 'completed') {
    return res.json({
      success: true,
      data: {
        id: user.id,
        company_id: user.company_id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        user_type: user.user_type,
        is_active: user.is_active,
        roles: [],
        permissions: [],
        onboarding: null,
        provisioning: { status: provisioningStatus },
      },
    });
  }

  // 2) completed أو null — النسخة الكاملة
  const roles = await pool.query(
    `SELECT r.id, r.name FROM roles r
     JOIN user_roles ur ON ur.role_id = r.id
     WHERE ur.user_id = $1`,
    [user.id]
  );

  const perms = await pool.query(
    `SELECT DISTINCT p.code FROM permissions p
     JOIN role_permissions rp ON rp.permission_id = p.id
     JOIN user_roles ur ON ur.role_id = rp.role_id
     WHERE ur.user_id = $1`,
    [user.id]
  );

  const onboarding = user.user_type === 'internal'
    ? await getOnboardingSafe(pool, user.company_id)
    : null;

  res.json({
    success: true,
    data: {
      ...user,
      roles: roles.rows.map((r) => r.name),
      permissions: perms.rows.map((p) => p.code),
      onboarding,
      provisioning: { status: 'completed' },
    },
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// REFRESH PROVISIONING TOKEN — يستبدل provisioning token بـ token كامل
// ═══════════════════════════════════════════════════════════════════════════

const refreshProvisioningToken = asyncHandler(async (req, res) => {
  const userId = req.user.id;
  const companyId = req.user.company_id;

  if (!companyId) {
    throw new ApiError(400, 'No company context');
  }

  // 1) تحقق من أن التهيئة اكتملت
  const provisioningStatus = await getProvisioningStatus(companyId);

  if (!provisioningStatus) {
    // شركة قديمة بلا مهمة — نسمح بإصدار token كامل
    const token = signFullToken(userId, companyId);
    return res.json({
      success: true,
      data: { token, provisioning: { status: 'completed' } },
    });
  }

  if (provisioningStatus !== 'completed') {
    throw new ApiError(403, `Provisioning not yet completed (status: ${provisioningStatus})`);
  }

  // 2) أصدر token كامل
  const token = signFullToken(userId, companyId);

  res.json({
    success: true,
    data: {
      token,
      provisioning: { status: 'completed' },
    },
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// CHANGE PASSWORD — لا تغيير (لكن يبقى يعمل)
// ═══════════════════════════════════════════════════════════════════════════

const changePassword = asyncHandler(async (req, res) => {
  const { current_password, new_password } = req.body;
  const full = await User.findByEmail(req.user.email);
  if (!full) throw new ApiError(404, 'User not found');

  const ok = await passwordUtil.compare(current_password, full.password_hash);
  if (!ok) throw new ApiError(401, 'Current password is incorrect');

  const hash = await passwordUtil.hash(new_password);
  await User.changePassword(req.user.id, req.user.company_id, hash);
  res.json({ success: true, message: 'Password changed successfully' });
});

// ═══════════════════════════════════════════════════════════════════════════
// EXTERNAL LOGIN — لا تغيير
// ═══════════════════════════════════════════════════════════════════════════

const externalLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body;
  const user = await User.findByEmail(email);

  if (!user) throw new ApiError(401, 'Invalid credentials');
  if (!user.is_active) throw new ApiError(403, 'Account is inactive');
  if (user.user_type !== 'external') {
    throw new ApiError(403, 'This endpoint is for external users only');
  }

  const ok = await passwordUtil.compare(password, user.password_hash);
  if (!ok) throw new ApiError(401, 'Invalid credentials');

  let entity;
  const cust = await pool.query(
    `SELECT id, name, email, phone, address, credit_limit
     FROM customers WHERE user_id = $1`,
    [user.id]
  );
  if (cust.rowCount) {
    entity = { type: 'customer', ...cust.rows[0] };
  } else {
    const sup = await pool.query(
      `SELECT id, name, email, phone, address
       FROM suppliers WHERE user_id = $1`,
      [user.id]
    );
    if (sup.rowCount) entity = { type: 'supplier', ...sup.rows[0] };
  }

  await pool.query(`UPDATE users SET last_login = NOW() WHERE id = $1`, [user.id]);

  delete user.password_hash;
  const token = signToken({ sub: user.id, company_id: user.company_id, external: true });

  res.json({ success: true, data: { user, entity, token } });
});

// ═══════════════════════════════════════════════════════════════════════════
// INDUSTRIES — لا تغيير
// ═══════════════════════════════════════════════════════════════════════════

const listPublicIndustries = asyncHandler(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT id, code, name, name_en, description, icon
     FROM industries
     WHERE is_active = TRUE
     ORDER BY sort_order ASC, name ASC`
  );
  res.json({ success: true, data: rows });
});

// ═══════════════════════════════════════════════════════════════════════════
// Exports
// ═══════════════════════════════════════════════════════════════════════════

module.exports = {
  registerCompany,
  login,
  externalLogin,
  me,
  refreshProvisioningToken,
  changePassword,
  listPublicIndustries,
};