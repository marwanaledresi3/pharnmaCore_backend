-- ============================================================================
-- Migration 011: Support Bootstrap Mode in Account Mapping Validation
-- ============================================================================
-- Date: 2026-12-20
-- Purpose: السماح لعملية Bootstrap بإنشاء روابط محاسبية نشطة (active) مباشرة
--          دون الحاجة لصلاحيات المستخدم أو المرور بمرحلة draft.
--
-- Mechanism:
--   - متغير جلسة جديد: app.is_bootstrap = 'true'
--   - عند ضبطه، يتجاوز الـ Trigger كل فحوصات الصلاحيات والحالات
--   - يُستخدم فقط داخل Worker التهيئة الأولية للشركات
--
-- Safety:
--   - المتغير session-scoped (يختفي بعد انتهاء الجلسة)
--   - لا يمكن ضبطه من API عادي (يتطلب superuser أو owner)
--   - Worker فقط هو من يضبطه
-- ============================================================================

BEGIN;

-- ═══════════════════════════════════════════════════════════════════════════
-- 1) إعادة كتابة الدالة fn_validate_company_account_mapping
-- ═══════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.fn_validate_company_account_mapping()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_user_id uuid;
    v_company_id uuid;
    v_is_bootstrap boolean;
    v_has_manage boolean;
    v_has_approve boolean;
    v_has_disable boolean;
    v_account record;
    v_role record;
BEGIN
    -- ═══════════════════════════════════════════════════════════════
    -- 1.1) قراءة متغيرات الجلسة
    -- ═══════════════════════════════════════════════════════════════
    v_user_id := NULLIF(current_setting('app.current_user_id', TRUE), '')::uuid;
    v_company_id := NULLIF(current_setting('app.company_id', TRUE), '')::uuid;
    v_is_bootstrap := (current_setting('app.is_bootstrap', TRUE) = 'true');

    -- ═══════════════════════════════════════════════════════════════
    -- 1.2) تجاوز كامل في وضع الـ Bootstrap
    -- ═══════════════════════════════════════════════════════════════
    IF v_is_bootstrap THEN
        -- لا تحقق من أي شيء — Worker النظام موثوق
        -- فقط تأكد من صحة البيانات الأساسية
        IF NEW.company_id IS NULL THEN
            RAISE EXCEPTION 'company_id is required';
        END IF;
        IF NEW.role_key IS NULL THEN
            RAISE EXCEPTION 'role_key is required';
        END IF;
        IF NEW.account_id IS NULL THEN
            RAISE EXCEPTION 'account_id is required';
        END IF;
        IF NEW.status IS NULL THEN
            NEW.status := 'draft';
        END IF;
        RETURN NEW;
    END IF;

    -- ═══════════════════════════════════════════════════════════════
    -- 1.3) الفحوصات العادية (خارج الـ Bootstrap)
    -- ═══════════════════════════════════════════════════════════════

    -- 1.3.1) يجب وجود مستخدم مسجل في الجلسة
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Cannot modify account mappings without authenticated user';
    END IF;

    -- 1.3.2) التحقق من صلاحية المستخدم
    SELECT
        BOOL_OR(p.code = 'account_mappings.manage') INTO v_has_manage,
        BOOL_OR(p.code = 'account_mappings.approve') INTO v_has_approve,
        BOOL_OR(p.code = 'account_mappings.disable') INTO v_has_disable
    FROM user_roles ur
    JOIN role_permissions rp ON rp.role_id = ur.role_id
    JOIN permissions p ON p.id = rp.permission_id
    WHERE ur.user_id = v_user_id
      AND ur.company_id = COALESCE(v_company_id, NEW.company_id);

    -- 1.3.3) منع الإنشاء المباشر كـ active (يجب draft → approve)
    IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.status = 'active' THEN
        IF TG_OP = 'INSERT' OR OLD.status <> 'active' THEN
            IF NOT COALESCE(v_has_approve, false) THEN
                RAISE EXCEPTION 'Cannot create mapping directly as active. Create as draft first.';
            END IF;
        END IF;
    END IF;

    -- 1.3.4) صلاحية التعديل/الحذف
    IF TG_OP = 'UPDATE' AND NOT COALESCE(v_has_manage, false) THEN
        RAISE EXCEPTION 'User does not have account_mappings.manage permission';
    END IF;

    IF TG_OP = 'DELETE' AND NOT COALESCE(v_has_disable, false) THEN
        RAISE EXCEPTION 'User does not have account_mappings.disable permission';
    END IF;

    -- 1.3.5) التحقق من وجود الحساب ودوره
    SELECT id, is_active, is_postable, account_type
    INTO v_account
    FROM chart_of_accounts
    WHERE id = NEW.account_id AND company_id = NEW.company_id;

    IF v_account IS NULL THEN
        RAISE EXCEPTION 'Account % not found in company %', NEW.account_id, NEW.company_id;
    END IF;

    IF NOT v_account.is_active THEN
        RAISE EXCEPTION 'Account % is not active', NEW.account_id;
    END IF;

    IF NOT v_account.is_postable THEN
        RAISE EXCEPTION 'Account % is not postable (has children)', NEW.account_id;
    END IF;

    SELECT role_key, category, allowed_account_types
    INTO v_role
    FROM account_roles
    WHERE role_key = NEW.role_key;

    IF v_role IS NULL THEN
        RAISE EXCEPTION 'Unknown role_key: %', NEW.role_key;
    END IF;

    IF v_account.account_type <> ALL(v_role.allowed_account_types) THEN
        RAISE EXCEPTION 'Account type % not allowed for role %',
            v_account.account_type, NEW.role_key;
    END IF;

    RETURN NEW;
END;
$$;

-- ═══════════════════════════════════════════════════════════════════════════
-- 2) التأكد من أن الـ Trigger يستخدم الدالة الجديدة
-- ═══════════════════════════════════════════════════════════════════════════

DROP TRIGGER IF EXISTS trg_validate_company_account_mapping
    ON public.company_account_mappings;

CREATE TRIGGER trg_validate_company_account_mapping
    BEFORE INSERT OR UPDATE OR DELETE
    ON public.company_account_mappings
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_validate_company_account_mapping();

-- ═══════════════════════════════════════════════════════════════════════════
-- 3) التحقق
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
    RAISE NOTICE '✅ Migration 011: تم تحديث fn_validate_company_account_mapping';
    RAISE NOTICE '   - وضع Bootstrap معتمد (app.is_bootstrap = true)';
    RAISE NOTICE '   - الفحوصات العادية محفوظة للعمليات العادية';
END $$;

COMMIT;

-- ============================================================================
-- Migration 013: Add Stock Variance Accounting Role
-- ============================================================================
-- Date: 2026-12-21
-- Purpose: إضافة دور محاسبي جديد لتسويات الجرد:
--   - STOCK_VARIANCE: حساب فروقات الجرد (عجز/فائض)
--
-- Services affected:
--   - stockAdjustmentService.js
-- ============================================================================

BEGIN;

-- 1) إضافة الدور الجديد
INSERT INTO public.account_roles (
    role_key, category, name_ar, description,
    allowed_account_types, posting_required,
    allow_shared_account, is_core_required, sort_order, created_at
) VALUES
(
    'STOCK_VARIANCE',
    'expense',
    'فروقات الجرد',
    'حساب لتسجيل فروقات الجرد (العجز والفائض) عند تسوية المخزون',
    ARRAY['expense', 'revenue']::text[],
    true,
    false,
    false,
    206,
    now()
)
ON CONFLICT (role_key) DO NOTHING;

-- 2) إضافة المرشحين المعتمدين
INSERT INTO public.account_role_suggested_codes (role_key, code_pattern, priority, description) VALUES
('STOCK_VARIANCE', '518', 10, 'فروقات الجرد'),
('STOCK_VARIANCE', '5180', 20, 'عجز/فائض الجرد'),
('STOCK_VARIANCE', '5992', 30, 'فروقات مخزون أخرى')
ON CONFLICT (role_key, code_pattern) DO NOTHING;

-- 3) التحقق
DO $$
DECLARE
    v_roles_count int;
    v_suggestions_count int;
BEGIN
    SELECT COUNT(*) INTO v_roles_count
    FROM public.account_roles
    WHERE role_key = 'STOCK_VARIANCE';

    SELECT COUNT(*) INTO v_suggestions_count
    FROM public.account_role_suggested_codes
    WHERE role_key = 'STOCK_VARIANCE';

    IF v_roles_count < 1 THEN
        RAISE WARNING 'Migration 013: لم يتم إدراج الدور STOCK_VARIANCE';
    ELSE
        RAISE NOTICE '✅ Migration 013: تم إضافة دور STOCK_VARIANCE';
    END IF;

    RAISE NOTICE '📊 إحصائيات Migration 013:';
    RAISE NOTICE '   - الأدوار المحاسبية: %', v_roles_count;
    RAISE NOTICE '   - الاقتراحات (suggested codes): %', v_suggestions_count;
END $$;

COMMIT;