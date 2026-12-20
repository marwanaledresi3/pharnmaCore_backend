-- ============================================================================
-- Migration 010: Add Cash Variance and Cheque Accounting Roles
-- ============================================================================
-- Date: 2026-12-19
-- Purpose: إضافة 5 أدوار محاسبية جديدة لدعم عمليات الخزينة والشيكات:
--   1. CASH_IN_TRANSIT      - تحويلات نقدية/بنكية في الطريق
--   2. CASH_SHORTAGE_EXPENSE - عجز جرد الصناديق النقدية
--   3. CASH_OVERAGE_INCOME   - زيادة جرد الصناديق النقدية
--   4. CHEQUES_IN_TRANSIT    - شيكات واردة برسم التحصيل
--   5. CHEQUES_PAYABLE       - شيكات صادرة (أوراق دفع)
--
-- Dependencies:
--   - Migration 000 (account_roles + account_role_suggested_codes tables)
--   - Migration 005 (permissions: account_mappings.*)
--
-- Services affected:
--   - cashRegisterService.js (CASH_IN_TRANSIT)
--   - cashShiftService.js (CASH_SHORTAGE_EXPENSE, CASH_OVERAGE_INCOME)
--   - chequeService.js (CHEQUES_IN_TRANSIT, CHEQUES_PAYABLE)
--
-- Idempotent: YES (ON CONFLICT DO NOTHING)
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1) إضافة الأدوار الجديدة إلى account_roles
-- ============================================================================

INSERT INTO public.account_roles (
    role_key,
    category,
    name_ar,
    description,
    allowed_account_types,
    posting_required,
    allow_shared_account,
    is_core_required,
    sort_order,
    created_at
) VALUES
-- 1.1) تحويلات في الطريق (وسيط بين الصناديق/البنوك)
(
    'CASH_IN_TRANSIT',
    'asset',
    'تحويلات نقدية في الطريق',
    'حساب وسيط لتتبع التحويلات بين الصناديق والبنوك حتى وصولها للوجهة',
    ARRAY['asset']::text[],
    true,   -- posting_required: يجب أن يكون الحساب قابلاً للترحيل
    false,  -- allow_shared_account: حساب حصري لكل شركة
    false,  -- is_core_required: اختياري (يُفعّل عند الحاجة للتحويلات)
    100,
    now()
),

-- 1.2) عجز جرد الصناديق
(
    'CASH_SHORTAGE_EXPENSE',
    'expense',
    'عجز الصناديق النقدية',
    'حساب مصروفي لتسجيل عجز الجرد عند إغلاق وردية الصندوق (الفرق السالب)',
    ARRAY['expense']::text[],
    true,
    false,
    false,
    200,
    now()
),

-- 1.3) زيادة جرد الصناديق
(
    'CASH_OVERAGE_INCOME',
    'revenue',
    'زيادة الصناديق النقدية',
    'حساب إيراد لتسجيل زيادة الجرد عند إغلاق وردية الصندوق (الفرق الموجب)',
    ARRAY['revenue', 'income']::text[],
    true,
    false,
    false,
    201,
    now()
),

-- 1.4) شيكات واردة برسم التحصيل
(
    'CHEQUES_IN_TRANSIT',
    'asset',
    'شيكات واردة برسم التحصيل',
    'حساب وسيط أصولي لتتبع الشيكات الواردة من العملاء حتى تحصيلها نقداً',
    ARRAY['asset']::text[],
    true,
    false,
    false,
    202,
    now()
),

-- 1.5) شيكات صادرة (أوراق دفع)
(
    'CHEQUES_PAYABLE',
    'liability',
    'أوراق دفع - شيكات صادرة',
    'حساب وسيط التزامي لتتبع الشيكات الصادرة للموردين حتى صرفها من البنك',
    ARRAY['liability']::text[],
    true,
    false,
    false,
    203,
    now()
)
ON CONFLICT (role_key) DO NOTHING;

-- ============================================================================
-- 2) إضافة المرشحين المعتمدين (Suggested Codes)
-- ============================================================================
-- هذه الأكواد هي اقتراحات ذكية عند ربط الحسابات عبر واجهة المستخدم
-- ويمكن للمحاسب اختيار حساب مختلف إذا رغب

INSERT INTO public.account_role_suggested_codes (role_key, code_pattern, priority, description) VALUES
-- 2.1) تحويلات في الطريق
('CASH_IN_TRANSIT', '1119', 10, 'تحويلات نقدية في الطريق'),
('CASH_IN_TRANSIT', '1118', 20, 'تحويلات بنكية في الطريق'),
('CASH_IN_TRANSIT', '1117', 30, 'تحويلات بين الفروع في الطريق'),

-- 2.2) عجز الصناديق
('CASH_SHORTAGE_EXPENSE', '5189', 10, 'عجز الصناديق النقدية'),
('CASH_SHORTAGE_EXPENSE', '5188', 20, 'عجز الجرد النقدي'),
('CASH_SHORTAGE_EXPENSE', '5990', 30, 'خسائر نقدية أخرى'),

-- 2.3) زيادة الصناديق
('CASH_OVERAGE_INCOME', '4189', 10, 'زيادة الصناديق النقدية'),
('CASH_OVERAGE_INCOME', '4188', 20, 'زيادة الجرد النقدي'),
('CASH_OVERAGE_INCOME', '4990', 30, 'إيرادات نقدية أخرى'),

-- 2.4) شيكات واردة برسم التحصيل
('CHEQUES_IN_TRANSIT', '1118', 10, 'شيكات واردة برسم التحصيل'),
('CHEQUES_IN_TRANSIT', '1116', 20, 'شيكات تحت التحصيل'),
('CHEQUES_IN_TRANSIT', '1115', 30, 'شيكات مودعة لم تُحصّل'),

-- 2.5) شيكات صادرة
('CHEQUES_PAYABLE', '2118', 10, 'أوراق دفع - شيكات صادرة'),
('CHEQUES_PAYABLE', '2116', 20, 'شيكات صادرة لم تُصرف'),
('CHEQUES_PAYABLE', '2115', 30, 'التزامات شيكات مستحقة')
ON CONFLICT (role_key, code_pattern) DO NOTHING;

-- ============================================================================
-- 3) التحقق من نجاح الإدراج
-- ============================================================================

DO $$
DECLARE
    v_roles_count int;
    v_suggestions_count int;
BEGIN
    -- عدد الأدوار المضافة/الموجودة
    SELECT COUNT(*) INTO v_roles_count
    FROM public.account_roles
    WHERE role_key IN (
        'CASH_IN_TRANSIT',
        'CASH_SHORTAGE_EXPENSE',
        'CASH_OVERAGE_INCOME',
        'CHEQUES_IN_TRANSIT',
        'CHEQUES_PAYABLE'
    );

    -- عدد الاقتراحات المضافة/الموجودة
    SELECT COUNT(*) INTO v_suggestions_count
    FROM public.account_role_suggested_codes
    WHERE role_key IN (
        'CASH_IN_TRANSIT',
        'CASH_SHORTAGE_EXPENSE',
        'CASH_OVERAGE_INCOME',
        'CHEQUES_IN_TRANSIT',
        'CHEQUES_PAYABLE'
    );

    -- التحقق من اكتمال الأدوار الخمسة
    IF v_roles_count < 5 THEN
        RAISE WARNING 'Migration 010: تم إدراج % أدوار فقط من 5 المطلوبة', v_roles_count;
    ELSE
        RAISE NOTICE '✅ Migration 010: تم إضافة/التحقق من 5 أدوار محاسبية جديدة';
    END IF;

    RAISE NOTICE '📊 إحصائيات Migration 010:';
    RAISE NOTICE '   - الأدوار المحاسبية: %', v_roles_count;
    RAISE NOTICE '   - الاقتراحات (suggested codes): %', v_suggestions_count;
END $$;

COMMIT;

-- ============================================================================
-- 4) استعلامات التحقق (اختيارية - للتشغيل اليدوي بعد الـ Migration)
-- ============================================================================

-- عرض الأدوار الجديدة المضافة:
-- SELECT role_key, category, name_ar, description, sort_order
-- FROM public.account_roles
-- WHERE role_key IN (
--     'CASH_IN_TRANSIT', 'CASH_SHORTAGE_EXPENSE', 'CASH_OVERAGE_INCOME',
--     'CHEQUES_IN_TRANSIT', 'CHEQUES_PAYABLE'
-- )
-- ORDER BY sort_order;

-- عرض الاقتراحات المعتمدة:
-- SELECT role_key, code_pattern, priority, description
-- FROM public.account_role_suggested_codes
-- WHERE role_key IN (
--     'CASH_IN_TRANSIT', 'CASH_SHORTAGE_EXPENSE', 'CASH_OVERAGE_INCOME',
--     'CHEQUES_IN_TRANSIT', 'CHEQUES_PAYABLE'
-- )
-- ORDER BY role_key, priority;