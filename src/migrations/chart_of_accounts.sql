BEGIN;

-- 1) جدول ربط الأدوار المحاسبية بحسابات الشركة الفعلية
CREATE TABLE IF NOT EXISTS public.company_account_mappings (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    role_key    varchar(60) NOT NULL,
    account_id  uuid NOT NULL REFERENCES public.chart_of_accounts(id) ON DELETE RESTRICT,
    notes       text,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_company_account_mapping UNIQUE (company_id, role_key),
    CONSTRAINT chk_cam_role_not_empty CHECK (btrim(role_key) <> '')
);

CREATE INDEX IF NOT EXISTS idx_cam_account ON public.company_account_mappings (account_id);

-- 2) تريغر التحقق: نفس الشركة + نشط + فرعي (قابل للترحيل)
CREATE OR REPLACE FUNCTION public.fn_validate_account_mapping()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_acc RECORD;
    v_has_children boolean;
BEGIN
    SELECT id, company_id, code, is_active INTO v_acc
      FROM public.chart_of_accounts
     WHERE id = NEW.account_id;

    IF v_acc IS NULL THEN
        RAISE EXCEPTION 'Account % not found', NEW.account_id;
    END IF;
    IF v_acc.company_id <> NEW.company_id THEN
        RAISE EXCEPTION 'Account % belongs to a different company', v_acc.code;
    END IF;
    IF NOT v_acc.is_active THEN
        RAISE EXCEPTION 'Account % is inactive and cannot be mapped to role %', v_acc.code, NEW.role_key;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.chart_of_accounts WHERE parent_id = NEW.account_id
    ) INTO v_has_children;

    IF v_has_children THEN
        RAISE EXCEPTION 'Account % has child accounts and cannot be mapped to role %', v_acc.code, NEW.role_key;
    END IF;

    NEW.role_key := UPPER(btrim(NEW.role_key));
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cam_validate ON public.company_account_mappings;
CREATE TRIGGER trg_cam_validate
    BEFORE INSERT OR UPDATE ON public.company_account_mappings
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_account_mapping();

DROP TRIGGER IF EXISTS trg_cam_updated_at ON public.company_account_mappings;
CREATE TRIGGER trg_cam_updated_at
    BEFORE UPDATE ON public.company_account_mappings
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 3) دالة Resolver مركزية في PostgreSQL (لا تنشئ حسابات أبداً!)
CREATE OR REPLACE FUNCTION public.fn_resolve_account_role(
    p_company_id     uuid,
    p_role_key       text,
    p_fallback_codes text[] DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_role text := UPPER(btrim(COALESCE(p_role_key, '')));
    v_id   uuid;
    v_code text;
    v_codes text[];
BEGIN
    -- أولاً: ابحث في الربط الصريح للشركة
    SELECT cam.account_id INTO v_id
      FROM public.company_account_mappings cam
      JOIN public.chart_of_accounts coa ON coa.id = cam.account_id
     WHERE cam.company_id = p_company_id
       AND cam.role_key = v_role
       AND coa.is_active = true
     LIMIT 1;

    IF v_id IS NOT NULL THEN
        RETURN v_id;
    END IF;

    -- ثانياً: Fallback انتقالي حسب الدور (حساب فرعي نشط فقط، بدون إنشاء تلقائي)
    v_codes := COALESCE(p_fallback_codes, CASE v_role
        WHEN 'CASH_MAIN'               THEN ARRAY['111101', '1111']
        WHEN 'BANK_DEFAULT'            THEN ARRAY['1112']
        WHEN 'ACCOUNTS_RECEIVABLE'     THEN ARRAY['1120', '1121', '112']
        WHEN 'INVENTORY'               THEN ARRAY['1130', '113']
        WHEN 'WIP_INVENTORY'           THEN ARRAY['1135']
        WHEN 'PREPAID_EXPENSES'        THEN ARRAY['1140', '116']
        WHEN 'VAT_INPUT'               THEN ARRAY['1141', '114', '2120', '212']
        WHEN 'VAT_OUTPUT'              THEN ARRAY['2141', '213', '2120', '212']
        WHEN 'VAT_PAYABLE'             THEN ARRAY['2120', '212']
        WHEN 'EMPLOYEE_CUSTODY'        THEN ARRAY['1150', '1125']
        WHEN 'EMPLOYEE_ADVANCES'       THEN ARRAY['1151', '1126']
        WHEN 'EMPLOYEE_LOANS'          THEN ARRAY['1152', '1127']
        WHEN 'ACCOUNTS_PAYABLE'        THEN ARRAY['2110', '2111', '211']
        WHEN 'SALARIES_PAYABLE'        THEN ARRAY['2130', '214']
        WHEN 'SOCIAL_INSURANCE_PAYABLE'THEN ARRAY['2131']
        WHEN 'INCOME_TAX_PAYABLE'      THEN ARRAY['2132']
        WHEN 'ACCRUED_EXPENSES'        THEN ARRAY['2140']
        WHEN 'RETAINED_EARNINGS'       THEN ARRAY['3200', '3210', '312']
        WHEN 'SALES_REVENUE'           THEN ARRAY['4100', '411']
        WHEN 'SERVICE_REVENUE'         THEN ARRAY['4200', '414']
        WHEN 'SALES_DISCOUNT'          THEN ARRAY['4900', '519']
        WHEN 'ASSET_SALE_GAIN'         THEN ARRAY['4120', '412']
        WHEN 'COGS'                    THEN ARRAY['5100', '511']
        WHEN 'SALARIES_EXPENSE'        THEN ARRAY['5200', '512']
        WHEN 'ALLOWANCES_EXPENSE'      THEN ARRAY['5210']
        WHEN 'OVERTIME_EXPENSE'        THEN ARRAY['5220']
        WHEN 'BONUS_EXPENSE'           THEN ARRAY['5230']
        WHEN 'SOCIAL_INSURANCE_EXPENSE'THEN ARRAY['5240']
        WHEN 'DEPRECIATION_EXPENSE'    THEN ARRAY['5250']
        WHEN 'ASSET_SALE_LOSS'         THEN ARRAY['5181']
        WHEN 'CUSTODY_CONSUMED_EXPENSE'THEN ARRAY['5182']
        WHEN 'INVENTORY_VARIANCE'      THEN ARRAY['518', '5180']
        WHEN 'ACCUMULATED_DEPRECIATION'THEN ARRAY['1221', '1220']
        ELSE ARRAY[]::text[]
    END);

    FOREACH v_code IN ARRAY v_codes LOOP
        SELECT coa.id INTO v_id
          FROM public.chart_of_accounts coa
         WHERE coa.company_id = p_company_id
           AND coa.code = v_code
           AND coa.is_active = true
           AND NOT EXISTS (
               SELECT 1 FROM public.chart_of_accounts ch WHERE ch.parent_id = coa.id
           )
         LIMIT 1;
        IF v_id IS NOT NULL THEN
            RETURN v_id;
        END IF;
    END LOOP;

    RAISE EXCEPTION 'Account role "%" is not mapped for company %', v_role, p_company_id;
END;
$$;

-- 4) دالة لملء الربط التلقائي لكل شركة بناءً على شجرتها الفعلية (مع منع تصادم الأسماء)
CREATE OR REPLACE FUNCTION public.fn_seed_company_account_mappings(p_company_id uuid)
RETURNS integer
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_roles text[] := ARRAY[
        'CASH_MAIN','BANK_DEFAULT','ACCOUNTS_RECEIVABLE','INVENTORY','WIP_INVENTORY',
        'PREPAID_EXPENSES','VAT_INPUT','VAT_OUTPUT','VAT_PAYABLE',
        'EMPLOYEE_CUSTODY','EMPLOYEE_ADVANCES','EMPLOYEE_LOANS',
        'ACCOUNTS_PAYABLE','SALARIES_PAYABLE','INCOME_TAX_PAYABLE','ACCRUED_EXPENSES',
        'RETAINED_EARNINGS','SALES_REVENUE','SERVICE_REVENUE','SALES_DISCOUNT',
        'ASSET_SALE_GAIN','COGS','SALARIES_EXPENSE','ALLOWANCES_EXPENSE',
        'OVERTIME_EXPENSE','BONUS_EXPENSE','SOCIAL_INSURANCE_EXPENSE',
        'DEPRECIATION_EXPENSE','ASSET_SALE_LOSS','CUSTODY_CONSUMED_EXPENSE',
        'INVENTORY_VARIANCE','ACCUMULATED_DEPRECIATION'
    ];
    v_r      text;
    v_acc_id uuid;
    v_count  integer := 0;
BEGIN
    FOREACH v_r IN ARRAY v_roles LOOP
        BEGIN
            v_acc_id := public.fn_resolve_account_role(p_company_id, v_r);
            INSERT INTO public.company_account_mappings (company_id, role_key, account_id)
            VALUES (p_company_id, v_r, v_acc_id)
            ON CONFLICT (company_id, role_key) DO NOTHING;
            IF FOUND THEN v_count := v_count + 1; END IF;
        EXCEPTION WHEN OTHERS THEN
            -- تجاهل الأدوار التي لا تملك الشركة حساباً لها بعد
            NULL;
        END;
    END LOOP;

    -- معالجة 2131 بحذر (تأمينات vs دفعات عملاء) حسب اسم الحساب
    INSERT INTO public.company_account_mappings (company_id, role_key, account_id)
    SELECT p_company_id, 'SOCIAL_INSURANCE_PAYABLE', coa.id
      FROM public.chart_of_accounts coa
     WHERE coa.company_id = p_company_id
       AND coa.code = '2131'
       AND coa.is_active = true
       AND coa.name ~ 'تأمين'
       AND NOT EXISTS (SELECT 1 FROM public.chart_of_accounts ch WHERE ch.parent_id = coa.id)
    ON CONFLICT (company_id, role_key) DO NOTHING;

    INSERT INTO public.company_account_mappings (company_id, role_key, account_id)
    SELECT p_company_id, 'CUSTOMER_ADVANCE', coa.id
      FROM public.chart_of_accounts coa
     WHERE coa.company_id = p_company_id
       AND coa.code = '2131'
       AND coa.is_active = true
       AND coa.name ~ 'دفعات'
       AND NOT EXISTS (SELECT 1 FROM public.chart_of_accounts ch WHERE ch.parent_id = coa.id)
    ON CONFLICT (company_id, role_key) DO NOTHING;

    RETURN v_count;
END;
$$;

COMMIT;