// controllers/OnboardingController.js
const { pool } = require('../config/pool');
const asyncHandler = require('../utils/asyncHandler');
const ApiError = require('../errors/ApiError');

// الحقول المسموح بتعديلها من المعالج (حماية من Mass Assignment)
const ALLOWED_PROFILE_FIELDS = [
  'primary_industry_id',
  'business_size',
  'operation_model',
  'has_multiple_branches',
  'uses_multi_currency',
  'uses_cost_centers',
  'requires_approval_workflows',
  'offering_type',
  'uses_global_catalog',
  'default_pricing_policy',
  'default_markup_percentage',
  'tax_enabled',
  'default_tax_rate',
  'revenue_models',
  'accepted_payment_methods',
  'uses_delivery_notes',
  'procurement_models',
  'requires_po_approval',
  'tracks_inventory',
  'has_multiple_warehouses',
  'inventory_valuation_method',
  'allow_negative_inventory',
  'tracks_batches',
  'tracks_expiry',
  'manufacturing_mode',
  'requires_manufacturing_qc',
  'project_management_mode',
  'uses_service_contracts',
  'uses_work_orders',
  'default_retention_percent',
  'extra_profile',
];

/**
 * GET /api/company/onboarding
 * جلب حالة المعالج + الملف الحالي + القوالب الذكية المتاحة
 */
const getOnboardingState = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;

  const [stateRes, templatesRes, industriesRes] = await Promise.all([
    pool.query(`SELECT * FROM public.fn_get_company_onboarding_state($1)`, [companyId]),
    pool.query(
      `SELECT * FROM public.industry_profile_templates
       WHERE is_active = TRUE
       ORDER BY sort_order ASC, template_name ASC`
    ),
    pool.query(
      `SELECT ci.industry_id, ci.is_primary, i.code, i.name, i.name_en, i.icon
       FROM company_industries ci
       JOIN industries i ON i.id = ci.industry_id
       WHERE ci.company_id = $1
       ORDER BY ci.is_primary DESC, i.sort_order ASC`,
      [companyId]
    ),
  ]);

  res.json({
    success: true,
    data: {
      ...(stateRes.rows[0] || {}),
      company_industries: industriesRes.rows,
      templates: templatesRes.rows,
    },
  });
});

/**
 * POST /api/company/onboarding/apply-template
 * عند اختيار المستخدم لنشاط في الخطوة 1: يعبّئ باقي الخطوات بالقالب الذكي فوراً
 */
const applyTemplate = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;
  const { industry_id, industry_code } = req.body;

  if (!industry_id && !industry_code) {
    throw new ApiError(400, 'industry_id or industry_code is required');
  }

  await pool.query(
    `SELECT public.fn_apply_industry_template_to_profile($1, $2, $3, TRUE)`,
    [companyId, industry_id || null, industry_code || null]
  );

  const { rows } = await pool.query(
    `SELECT * FROM public.fn_get_company_onboarding_state($1)`,
    [companyId]
  );

  res.json({ success: true, data: rows[0] });
});

/**
 * PATCH /api/company/onboarding/step
 * حفظ تقدم خطوة محددة (1..7) والأنشطة الفرعية
 */
const saveStep = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;
  const { step, data = {}, secondary_industry_ids } = req.body;

  if (!Number.isInteger(step) || step < 1 || step > 7) {
    throw new ApiError(400, 'step must be an integer between 1 and 7');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // تحديث الحقول المسموحة فقط
    const updates = [];
    const values = [companyId];
    let idx = 2;

    for (const field of ALLOWED_PROFILE_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(data, field) && data[field] !== undefined) {
        updates.push(`${field} = $${idx}`);
        values.push(field === 'extra_profile' ? JSON.stringify(data[field]) : data[field]);
        idx++;
      }
    }

    updates.push(`onboarding_status = CASE WHEN onboarding_status = 'not_started' THEN 'in_progress' ELSE onboarding_status END`);
    updates.push(`onboarding_started_at = COALESCE(onboarding_started_at, NOW())`);
    updates.push(`current_step = GREATEST(current_step, LEAST($${idx}, 7))`);
    values.push(step + 1);
    idx++;

    updates.push(`completed_steps = (SELECT ARRAY(SELECT DISTINCT unnest(completed_steps || ARRAY[$${idx}::int]) ORDER BY 1))`);
    values.push(step);

    await client.query(
      `UPDATE public.company_business_profiles
       SET ${updates.join(', ')}
       WHERE company_id = $1`,
      values
    );

    // تحديث الأنشطة الإضافية إن أُرسلت في الخطوة 1
    if (Array.isArray(secondary_industry_ids)) {
      await client.query(
        `DELETE FROM public.company_industries
         WHERE company_id = $1 AND is_primary = FALSE`,
        [companyId]
      );
      for (const indId of secondary_industry_ids) {
        await client.query(
          `INSERT INTO public.company_industries (company_id, industry_id, is_primary, created_by)
           VALUES ($1, $2, FALSE, $3)
           ON CONFLICT (company_id, industry_id) DO NOTHING`,
          [companyId, indId, req.user.id]
        );
      }
    }

    const { rows } = await client.query(
      `SELECT * FROM public.fn_get_company_onboarding_state($1)`,
      [companyId]
    );

    await client.query('COMMIT');
    res.json({ success: true, data: rows[0] });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

/**
 * POST /api/company/onboarding/complete
 * إنهاء المعالج وتطبيق النموذج على وحدات وإعدادات النظام فعلياً
 */
const completeOnboarding = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;
  const userId = req.user.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // حفظ أي بيانات أخيرة مرسلة مع زر الإنهاء
    if (req.body && typeof req.body.data === 'object') {
      const updates = [];
      const values = [companyId];
      let idx = 2;
      for (const field of ALLOWED_PROFILE_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(req.body.data, field) && req.body.data[field] !== undefined) {
          updates.push(`${field} = $${idx}`);
          values.push(field === 'extra_profile' ? JSON.stringify(req.body.data[field]) : req.body.data[field]);
          idx++;
        }
      }
      if (updates.length) {
        await client.query(
          `UPDATE public.company_business_profiles SET ${updates.join(', ')} WHERE company_id = $1`,
          values
        );
      }
    }

    // تطبيق النموذج على company_modules + settings + warehouses + fiscal_years
    const applyRes = await client.query(
      `SELECT public.fn_apply_company_business_profile($1, $2, TRUE) AS result`,
      [companyId, userId]
    );

    const modRes = await client.query(
      `SELECT m.code, m.name
       FROM company_modules cm
       JOIN modules m ON m.id = cm.module_id
       WHERE cm.company_id = $1 AND cm.is_enabled = TRUE AND m.is_active = TRUE
       ORDER BY m.sort_order ASC`,
      [companyId]
    );

    await client.query('COMMIT');

    res.json({
      success: true,
      data: {
        applied: applyRes.rows[0].result,
        enabled_modules: modRes.rows,
      },
    });
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
});

/**
 * POST /api/company/onboarding/skip
 * تخطي المعالج مؤقتاً مع الإبقاء على الإعدادات الافتراضية
 */
const skipOnboarding = asyncHandler(async (req, res) => {
  const companyId = req.user.company_id;
  await pool.query(
    `UPDATE public.company_business_profiles
     SET onboarding_status = 'skipped',
         onboarding_skipped_at = NOW()
     WHERE company_id = $1`,
    [companyId]
  );
  res.json({ success: true, message: 'Onboarding skipped' });
});

module.exports = {
  getOnboardingState,
  applyTemplate,
  saveStep,
  completeOnboarding,
  skipOnboarding,
};