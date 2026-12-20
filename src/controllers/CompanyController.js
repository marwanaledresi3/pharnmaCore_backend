// controllers/CompanyController.js
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');
const Company = require('../models/Company');
const Currency = require('../models/Currency');
const { pool } = require('../config/pool');
const cloudinary = require('../config/cloudinary');
const streamifier = require('streamifier');
const settingsService = require('../services/settingsService');
const { resolveAccountTreeIds } = require('../services/accountResolver');
const { setTenantContext } = require('../services/treasury/treasuryHelper');
const passwordUtil = require('../utils/password');

const isOwner = (user) => (user?.roles || []).includes('Owner');

async function runInTx(companyId, userId, exec) {
  const client = await pool.connect();
  let destroyClient = false;
  try {
    await client.query('BEGIN');
    await setTenantContext(client, companyId, userId);
    const result = await exec(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rbErr) {
      destroyClient = true;
      console.error('[CompanyController] ROLLBACK failed:', rbErr.message);
    }
    throw err;
  } finally {
    client.release(destroyClient);
  }
}

// جلب الشركات والموردين ضمن نطاق الشركة/الصلاحية
const getAllVendorsAndSuppliers = asyncHandler(async (req, res) => {
  const vendors = await Company.findAllVendors(req.user.company_id, req.user);
  res.json({
    success: true,
    count: vendors.length,
    data: vendors,
  });
});

// جلب الشركات ضمن نطاق الصلاحية
const getCompaniesOnly = asyncHandler(async (req, res) => {
  const companies = await Company.findAllCompanies(req.user.company_id, req.user);
  res.json({
    success: true,
    count: companies.length,
    data: companies,
  });
});

const getCurrent = asyncHandler(async (req, res) => {
  const company = await Company.findById(req.user.company_id);
  if (!company) {
    throw new ApiError(404, 'Company not found');
  }
  return res.status(200).json({
    success: true,
    data: company,
  });
});

const updateCurrent = asyncHandler(async (req, res) => {
  const payload = {
    name: req.body.name,
    name_en: req.body.name_en,
    logo_url: req.body.logo_url,
    use_shared_logo: req.body.use_shared_logo,
    phone: req.body.phone,
    email: req.body.email,
    address: req.body.address,
    tax_number: req.body.tax_number,
    website: req.body.website,
    country: req.body.country,
    city: req.body.city,
  };
  const updated = await Company.update(req.user.company_id, payload);
  if (!updated) throw new ApiError(400, 'No valid fields to update');
  res.json({ success: true, data: updated.rows?.[0] || updated });
});

/**
 * DELETE /companies/current
 * حذف حساب الشركة نهائياً — مخصص للـ Owner فقط بعد تأكيد كلمة المرور واسم الشركة
 */
const deleteCurrent = asyncHandler(async (req, res) => {
  if (!isOwner(req.user)) {
    throw new ApiError(403, 'فقط مالك الشركة يمكنه حذف حساب الشركة');
  }
  const companyId = req.user.company_id;
  const userId = req.user.id || req.user.userId;
  const { password, confirm_name } = req.body || {};
  if (!password) {
    throw new ApiError(400, 'كلمة المرور مطلوبة لتأكيد الحذف');
  }

  await runInTx(companyId, userId, async (client) => {
    const userRes = await client.query(
      `SELECT u.id, u.password_hash, c.name AS company_name
       FROM public.users u
       JOIN public.companies c ON c.id = u.company_id
       WHERE u.id = $1 AND u.company_id = $2`,
      [userId, companyId]
    );
    if (!userRes.rowCount) {
      throw new ApiError(404, 'المستخدم أو الشركة غير موجود');
    }
    const { password_hash: passwordHash, company_name: companyName } = userRes.rows[0];
    if (!confirm_name || String(confirm_name).trim() !== String(companyName).trim()) {
      throw new ApiError(400, 'اسم الشركة المدخل غير مطابق لاسم الشركة الحالي');
    }
    const isValid =
      typeof passwordUtil.verify === 'function'
        ? await passwordUtil.verify(password, passwordHash)
        : await passwordUtil.compare(password, passwordHash);
    if (!isValid) {
      throw new ApiError(403, 'كلمة المرور غير صحيحة');
    }
    await Company.deleteAccount(companyId, userId, client);
  });

  if (typeof res.clearCookie === 'function') {
    res.clearCookie('token');
    res.clearCookie('refreshToken');
  }
  res.json({
    success: true,
    message: 'تم حذف حساب الشركة وجميع بياناتها نهائياً',
  });
});

const getSettings = asyncHandler(async (req, res) => {
  const r = await pool.query(
    `SELECT key, value FROM settings WHERE company_id = $1 ORDER BY key`,
    [req.user.company_id]
  );
  const settings = {};
  for (const row of r.rows) settings[row.key] = row.value;
  res.json({ success: true, data: settings });
});

/**
 * PUT /companies/settings
 * تحديث إعدادات الشركة (جزئي)
 */
const updateSettings = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;
  const userId = req.user.id || req.user.userId;
  const entries = Object.entries(req.body || {});
  if (!entries.length) throw new ApiError(400, 'No settings provided');

  const result = await runInTx(companyId, userId, async (client) => {
    const resUpdate = await settingsService.updateMany(companyId, req.body, client);
    if (resUpdate.errors?.length > 0) {
      throw new ApiError(400, {
        message: 'بعض الإعدادات غير صحيحة',
        errors: resUpdate.errors,
      });
    }
    return resUpdate;
  });

  res.json({
    success: true,
    message: `تم تحديث ${result.updated.length} إعداد`,
    data: { updated: result.updated },
  });
});

/**
 * GET /companies/settings/grouped
 */
const getSettingsGrouped = asyncHandler(async (req, res) => {
  const grouped = await settingsService.getGrouped(req.user.company_id);
  res.json({
    success: true,
    data: grouped,
  });
});

/**
 * تغيير العملة الأساسية للشركة
 * مسموح فقط للـ Owner، وفقط إذا لا توجد قيود/فواتير/أوامر
 */
const changeCurrency = asyncHandler(async (req, res) => {
  if (!isOwner(req.user)) {
    throw new ApiError(403, 'Only the company owner can change the base currency');
  }
  const companyId = req.user.company_id;
  const userId = req.user.id || req.user.userId;
  const { currency_id } = req.body || {};

  if (!currency_id) {
    throw new ApiError(400, 'currency_id is required');
  }

  const currency = await Currency.findById(currency_id);
  if (!currency) throw new ApiError(400, 'Currency not found');

  const current = await Company.findById(companyId);
  if (!current) throw new ApiError(404, 'Company not found');
  if (current.currency_id === currency_id) {
    throw new ApiError(400, 'Currency is already the company base currency');
  }

  const check = await Company.canChangeCurrency(companyId);
  if (!check.can_change) {
    throw new ApiError(400, check.details.message);
  }

  const updated = await runInTx(companyId, userId, async (client) => {
    return Company.changeCurrency(companyId, currency_id, client);
  });

  res.json({
    success: true,
    message: 'تم تغيير العملة الأساسية بنجاح',
    data: updated.rows?.[0] || updated,
    warnings:
      check.price_history > 0
        ? [`يوجد ${check.price_history} سجل تغيّر سعر بتاريخ سابق — لن تتأثر`]
        : [],
  });
});

/**
 * POST /companies/external-users
 */
const createExternalUser = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;
  const userId = req.user.id || req.user.userId;
  const {
    user_type,
    name,
    email,
    password,
    phone,
    address,
    tax_number,
    credit_limit,
  } = req.body || {};

  if (!['customer', 'supplier'].includes(user_type)) {
    throw new ApiError(400, 'user_type must be customer or supplier');
  }
  if (!name || !email || !password) {
    throw new ApiError(400, 'name, email, and password are required');
  }

  let safeCreditLimit = 0;
  if (credit_limit !== undefined && credit_limit !== null) {
    safeCreditLimit = Number(credit_limit);
    if (!Number.isFinite(safeCreditLimit) || safeCreditLimit < 0) {
      throw new ApiError(400, 'Invalid credit_limit');
    }
  }

  const created = await runInTx(companyId, userId, async (client) => {
    const dup = await client.query(
      `SELECT 1 FROM users WHERE LOWER(email) = LOWER($1) AND company_id = $2`,
      [email, companyId]
    );
    if (dup.rowCount) throw new ApiError(409, 'Email already registered');

    const hash = await passwordUtil.hash(password);
    const userRes = await client.query(
      `INSERT INTO users (company_id, name, email, password_hash, user_type, is_active)
       VALUES ($1, $2, $3, $4, 'external', TRUE)
       RETURNING id, name, email, user_type`,
      [companyId, name, email, hash]
    );
    const user = userRes.rows[0];

    if (user_type === 'customer') {
      const r = await client.query(
        `INSERT INTO customers
           (company_id, user_id, name, phone, email, address, tax_number, credit_limit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, name, email, is_active`,
        [
          companyId,
          user.id,
          name,
          phone || null,
          email,
          address || null,
          tax_number || null,
          safeCreditLimit,
        ]
      );
      return { user, customer: r.rows[0] };
    }

    const r = await client.query(
      `INSERT INTO suppliers
         (company_id, user_id, name, phone, email, address, tax_number)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING id, name, email, is_active`,
      [companyId, user.id, name, phone || null, email, address || null, tax_number || null]
    );
    return { user, supplier: r.rows[0] };
  });

  res.status(201).json({ success: true, data: created });
});

const update = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;
  const payload = {
    name: req.body.name,
    name_en: req.body.name_en,
    logo_url: req.body.logo_url,
    use_shared_logo: req.body.use_shared_logo,
    phone: req.body.phone,
    email: req.body.email,
    address: req.body.address,
    tax_number: req.body.tax_number,
    default_markup_percentage: req.body.default_markup_percentage,
  };
  const result = await Company.update(companyId, payload);
  if (!result) throw new ApiError(400, 'No valid fields to update');
  res.json({ success: true, data: result.rows?.[0] || result });
});

const uploadLogo = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;
  const userId = req.user.id || req.user.userId;

  if (!req.file) {
    throw new ApiError(400, 'لم يتم رفع أي ملف');
  }
  const company = await Company.findById(companyId);
  if (!company) {
    throw new ApiError(404, `الشركة بالمعرف ${companyId} غير موجودة.`);
  }

  const result = await new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      { folder: 'company-logos', resource_type: 'image' },
      (error, uploadRes) => (error ? reject(error) : resolve(uploadRes))
    );
    streamifier.createReadStream(req.file.buffer).pipe(uploadStream);
  });

  let branding;
  try {
    branding = await runInTx(companyId, userId, async (client) => {
      return Company.upsertBranding(
        companyId,
        { logo_url: result.secure_url, use_shared_logo: false },
        client
      );
    });
  } catch (dbErr) {
    await cloudinary.uploader.destroy(result.public_id).catch(() => {});
    throw new ApiError(500, 'فشل حفظ الشعار.');
  }

  res.json({
    success: true,
    message: 'تم رفع الشعار بنجاح.',
    data: branding.rows?.[0] || branding,
  });
});

const checkCurrencyChange = asyncHandler(async (req, res) => {
  if (!isOwner(req.user)) {
    throw new ApiError(403, 'Only the company owner can check currency change eligibility');
  }
  const readiness = await Company.getCurrencyChangeReadiness(req.user.company_id);
  res.json({ success: true, data: readiness });
});

const getPaymentAccounts = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;

  const [cashTreeIds, bankTreeIds] = await Promise.all([
    resolveAccountTreeIds(null, companyId, 'CASH_MAIN'),
    resolveAccountTreeIds(null, companyId, 'BANK_DEFAULT'),
  ]);

  const { rows } = await pool.query(
    `SELECT id, code, name, account_type,
            CASE
              WHEN id = ANY($2::uuid[]) THEN 'cash'
              WHEN id = ANY($3::uuid[]) THEN 'bank'
            END AS category
     FROM chart_of_accounts
     WHERE company_id = $1
       AND is_active = TRUE
       AND is_postable = TRUE
       AND (id = ANY($2::uuid[]) OR id = ANY($3::uuid[]))
     ORDER BY code ASC`,
    [companyId, cashTreeIds, bankTreeIds]
  );

  res.json({
    success: true,
    data: {
      cash_accounts: rows.filter((r) => r.category === 'cash'),
      bank_accounts: rows.filter((r) => r.category === 'bank'),
    },
  });
});

module.exports = {
  getAllVendorsAndSuppliers,
  getCompaniesOnly,
  getCurrent,
  updateCurrent,
  getSettings,
  updateSettings,
  deleteCurrent,
  changeCurrency,
  createExternalUser,
  uploadLogo,
  update,
  checkCurrencyChange,
  getSettingsGrouped,
  getPaymentAccounts,
};