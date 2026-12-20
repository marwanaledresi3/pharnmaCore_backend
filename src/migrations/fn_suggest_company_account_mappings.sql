BEGIN;

-- ============================================================================
-- 1) تحصين chart_of_accounts و journal_entry_lines
-- ============================================================================

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'uq_coa_company_id_id'
           AND conrelid = 'public.chart_of_accounts'::regclass
    ) THEN
        ALTER TABLE public.chart_of_accounts
            ADD CONSTRAINT uq_coa_company_id_id UNIQUE (company_id, id);
    END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fn_guard_chart_of_accounts()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_parent_company     uuid;
    v_mapped_role        text;
    v_parent_mapped_role text;
BEGIN
    -- 1) منع نقل الحساب من شركة إلى أخرى نهائياً
    IF TG_OP = 'UPDATE' AND NEW.company_id IS DISTINCT FROM OLD.company_id THEN
        RAISE EXCEPTION 'Cannot change company_id of account "%" (%)', OLD.code, OLD.id;
    END IF;

    -- 2) التحقق من الحساب الأب (نفس الشركة + منع الربط بالنفس + عدم كسر ربط ترحيل نشط)
    IF NEW.parent_id IS NOT NULL THEN
        IF NEW.parent_id = NEW.id THEN
            RAISE EXCEPTION 'Account "%" cannot be its own parent', NEW.code;
        END IF;

        SELECT company_id INTO v_parent_company
          FROM public.chart_of_accounts
         WHERE id = NEW.parent_id;

        IF v_parent_company IS NULL THEN
            RAISE EXCEPTION 'Parent account % not found', NEW.parent_id;
        END IF;
        IF v_parent_company <> NEW.company_id THEN
            RAISE EXCEPTION 'Parent account belongs to a different company';
        END IF;

        -- منع تحويل حساب مربوط بوظيفة ترحيل نشطة إلى حساب أب
        IF to_regclass('public.company_account_mappings') IS NOT NULL THEN
            SELECT cam.role_key INTO v_parent_mapped_role
              FROM public.company_account_mappings cam
              JOIN public.account_roles ar ON ar.role_key = cam.role_key
             WHERE cam.company_id = NEW.company_id
               AND cam.account_id = NEW.parent_id
               AND cam.status = 'active'
               AND ar.posting_required = true
             LIMIT 1;

            IF v_parent_mapped_role IS NOT NULL THEN
                RAISE EXCEPTION 'Cannot add child under account %: it is actively mapped to postable role "%". Remap the role first.',
                    NEW.parent_id, v_parent_mapped_role;
            END IF;
        END IF;
    END IF;

    -- 3) منع تعطيل حساب مربوط بوظيفة نشطة
    IF TG_OP = 'UPDATE' AND OLD.is_active = true AND NEW.is_active = false THEN
        IF to_regclass('public.company_account_mappings') IS NOT NULL THEN
            SELECT role_key INTO v_mapped_role
              FROM public.company_account_mappings
             WHERE company_id = NEW.company_id
               AND account_id = NEW.id
               AND status = 'active'
             LIMIT 1;

            IF v_mapped_role IS NOT NULL THEN
                RAISE EXCEPTION 'Cannot deactivate account "%" (%): mapped to active role "%". Update mapping first.',
                    NEW.code, NEW.name, v_mapped_role;
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_coa_guard ON public.chart_of_accounts;
CREATE TRIGGER trg_coa_guard
    BEFORE INSERT OR UPDATE OF company_id, parent_id, is_active ON public.chart_of_accounts
    FOR EACH ROW EXECUTE FUNCTION public.fn_guard_chart_of_accounts();

-- تحصين check_account_postable() ليفحص تطابق الشركة + INSERT و UPDATE
CREATE OR REPLACE FUNCTION public.check_account_postable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_acc          RECORD;
    v_je_company   uuid;
    v_has_children boolean;
BEGIN
    SELECT id, company_id, is_active, code
      INTO v_acc
      FROM public.chart_of_accounts
     WHERE id = NEW.account_id;

    IF v_acc IS NULL THEN
        RAISE EXCEPTION 'Account % not found', NEW.account_id;
    END IF;

    SELECT company_id INTO v_je_company
      FROM public.journal_entries
     WHERE id = NEW.journal_entry_id;

    IF v_je_company IS NOT NULL AND v_acc.company_id <> v_je_company THEN
        RAISE EXCEPTION 'Account % belongs to a different company than journal entry', v_acc.code;
    END IF;

    IF NOT v_acc.is_active THEN
        RAISE EXCEPTION 'Account % is inactive', v_acc.code;
    END IF;

    SELECT EXISTS (
        SELECT 1 FROM public.chart_of_accounts WHERE parent_id = NEW.account_id
    ) INTO v_has_children;

    IF v_has_children THEN
        RAISE EXCEPTION 'Account % is not postable (has children)', v_acc.code;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_account_postable ON public.journal_entry_lines;
CREATE TRIGGER trg_account_postable
    BEFORE INSERT OR UPDATE OF account_id ON public.journal_entry_lines
    FOR EACH ROW EXECUTE FUNCTION public.check_account_postable();


-- ============================================================================
-- 2) قاموس الوظائف المحاسبية القياسي: public.account_roles
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.account_roles (
    role_key               varchar(60) PRIMARY KEY,
    category               varchar(40) NOT NULL,
    name_ar                varchar(150) NOT NULL,
    description            text,
    allowed_account_types  text[] NOT NULL,
    posting_required       boolean NOT NULL DEFAULT true,
    allow_shared_account   boolean NOT NULL DEFAULT false,
    is_core_required       boolean NOT NULL DEFAULT true,
    sort_order             integer NOT NULL DEFAULT 0,
    created_at             timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.account_roles
    (role_key, category, name_ar, allowed_account_types, posting_required, allow_shared_account, is_core_required, sort_order)
VALUES
    -- الخزينة والبنوك
    ('CASH_MAIN',                  'treasury', 'الصندوق الرئيسي',                    ARRAY['asset'],            true,  false, true,  10),
    ('BANK_DEFAULT',               'treasury', 'الحساب البنكي الافتراضي',            ARRAY['asset'],            true,  false, true,  20),
    ('CHEQUES_UNDER_COLLECTION',   'treasury', 'شيكات وأوراق قبض تحت التحصيل',       ARRAY['asset'],            true,  false, false, 30),
    ('CHEQUES_PAYABLE',            'treasury', 'شيكات وأوراق دفع صادرة',            ARRAY['liability'],        true,  false, false, 40),

    -- الذمم والمخزون والضريبة
    ('ACCOUNTS_RECEIVABLE',        'ar_ap',    'ذمم العملاء (المدينون)',              ARRAY['asset'],            true,  false, true,  50),
    ('ACCOUNTS_PAYABLE',           'ar_ap',    'ذمم الموردين (الدائنون)',             ARRAY['liability'],        true,  false, true,  60),
    ('CUSTOMER_ADVANCE',           'ar_ap',    'دفعات مقدمة من العملاء',              ARRAY['liability'],        true,  false, false, 70),
    ('SUPPLIER_ADVANCE',           'ar_ap',    'دفعات مقدمة للموردين',               ARRAY['asset'],            true,  false, false, 80),
    ('INVENTORY',                  'inventory','المخزون',                             ARRAY['asset'],            true,  false, true,  90),
    ('PREPAID_EXPENSES',           'assets',   'مصروفات مدفوعة مقدماً',               ARRAY['asset'],            true,  false, false, 95),
    ('VAT_INPUT',                  'tax',      'ضريبة القيمة المضافة - مدخلات',       ARRAY['asset','liability'],true,  true,  true,  100),
    ('VAT_OUTPUT',                 'tax',      'ضريبة القيمة المضافة - مخرجات',       ARRAY['liability'],        true,  true,  true,  110),
    ('VAT_PAYABLE',                'tax',      'ضريبة القيمة المضافة المستحقة',       ARRAY['liability'],        true,  true,  true,  120),

    -- الإيرادات والتكاليف والمصروفات التشغيلية
    ('SALES_REVENUE',              'revenue',  'إيرادات المبيعات',                    ARRAY['revenue','income'], true,  true,  true,  130),
    ('SERVICE_REVENUE',            'revenue',  'إيرادات الخدمات',                     ARRAY['revenue','income'], true,  true,  false, 140),
    ('SALES_DISCOUNT',             'revenue',  'خصم المبيعات المسموح به',             ARRAY['revenue','expense'],true,  false, false, 150),
    ('OTHER_REVENUE',              'revenue',  'إيرادات أخرى',                        ARRAY['revenue','income'], true,  true,  false, 160),
    ('COGS',                       'expense',  'تكلفة البضاعة المباعة',               ARRAY['expense','cogs'],   true,  true,  true,  170),
    ('INVENTORY_VARIANCE',         'expense',  'فروقات وتعديلات الجرد',               ARRAY['expense'],          true,  true,  false, 180),
    ('OTHER_EXPENSE',              'expense',  'مصروفات أخرى',                        ARRAY['expense'],          true,  true,  false, 190),

    -- حقوق الملكية
    ('RETAINED_EARNINGS',          'equity',   'الأرباح المحتجزة / المبقاة',          ARRAY['equity'],           true,  false, true,  200),

    -- الموارد البشرية والعهد والسلف
    ('SALARIES_EXPENSE',           'hr',       'مصروف الرواتب والأجور',               ARRAY['expense'],          true,  false, false, 210),
    ('ALLOWANCES_EXPENSE',         'hr',       'مصروف البدلات',                       ARRAY['expense'],          true,  false, false, 212),
    ('OVERTIME_EXPENSE',           'hr',       'مصروف العمل الإضافي',                 ARRAY['expense'],          true,  false, false, 214),
    ('BONUS_EXPENSE',              'hr',       'مصروف المكافآت',                      ARRAY['expense'],          true,  false, false, 216),
    ('SOCIAL_INSURANCE_EXPENSE',   'hr',       'تأمينات اجتماعية - حصة الشركة',      ARRAY['expense'],          true,  false, false, 220),
    ('SALARIES_PAYABLE',           'hr',       'الرواتب المستحقة',                    ARRAY['liability'],        true,  false, false, 230),
    ('SOCIAL_INSURANCE_PAYABLE',   'hr',       'تأمينات اجتماعية مستحقة',             ARRAY['liability'],        true,  false, false, 240),
    ('INCOME_TAX_PAYABLE',         'hr',       'ضريبة دخل مستحقة',                    ARRAY['liability'],        true,  false, false, 250),
    ('ACCRUED_EXPENSES',           'liability','مصروفات مستحقة',                      ARRAY['liability'],        true,  false, false, 255),
    ('EMPLOYEE_CUSTODY',           'hr',       'ذمم الموظفين - عهد',                  ARRAY['asset'],            true,  false, false, 260),
    ('EMPLOYEE_ADVANCES',          'hr',       'ذمم الموظفين - سلف',                  ARRAY['asset'],            true,  false, false, 270),
    ('EMPLOYEE_LOANS',             'hr',       'ذمم الموظفين - قروض',                 ARRAY['asset'],            true,  false, false, 280),
    ('CUSTODY_CONSUMED_EXPENSE',   'hr',       'مصروف عهد مستهلكة',                   ARRAY['expense'],          true,  false, false, 290),

    -- الأصول الثابتة
    ('FIXED_ASSETS_DEFAULT',       'assets',   'أصول ثابتة (معدات وأجهزة)',           ARRAY['asset'],            true,  false, false, 300),
    ('ACCUMULATED_DEPRECIATION',   'assets',   'مجمع الإهلاك الافتراضي',              ARRAY['asset'],            true,  false, false, 310),
    ('DEPRECIATION_EXPENSE',       'assets',   'مصروف الإهلاك',                       ARRAY['expense'],          true,  false, false, 320),
    ('ASSET_SALE_GAIN',            'assets',   'أرباح بيع أصول ثابتة',                ARRAY['revenue','income'], true,  true,  false, 330),
    ('ASSET_SALE_LOSS',            'assets',   'خسائر بيع واستبعاد أصول',             ARRAY['expense'],          true,  true,  false, 340),

    -- التصنيع والمشاريع والخدمات
    ('WIP_INVENTORY',              'mfg',      'إنتاج تحت التشغيل - WIP',             ARRAY['asset'],            true,  false, false, 350),
    ('MFG_OVERHEAD_OFFSET',        'mfg',      'أجور وتكاليف صناعية محملة',           ARRAY['expense'],          true,  false, false, 360),
    ('MFG_SCRAP_LOSS',             'mfg',      'خسائر هالك الإنتاج',                  ARRAY['expense'],          true,  false, false, 370),
    ('PROJECTS_REVENUE',           'projects', 'إيرادات المشاريع والمقاولات',         ARRAY['revenue','income'], true,  true,  false, 380),
    ('PROJECTS_SUBCONTRACTOR_COST','projects', 'تكاليف مقاولي الباطن',                ARRAY['expense'],          true,  false, false, 390),
    ('PROJECTS_MATERIAL_COST',     'projects', 'تكلفة مواد المشاريع',                 ARRAY['expense'],          true,  false, false, 400),
    ('CUSTOMER_RETENTION',         'projects', 'محجوز ضمان لدى العملاء',              ARRAY['asset'],            true,  false, false, 410),
    ('SUBCONTRACTOR_RETENTION',    'projects', 'محجوز ضمان مقاولي الباطن',            ARRAY['liability'],        true,  false, false, 420),
    ('SUBCONTRACTOR_ADVANCE',      'projects', 'دفعات مقدمة لمقاولي الباطن',          ARRAY['asset'],            true,  false, false, 430),
    ('SERVICE_MATERIAL_COST',      'services', 'تكلفة مواد وقطع غيار الخدمات',        ARRAY['expense'],          true,  false, false, 440)
ON CONFLICT (role_key) DO UPDATE
   SET category              = EXCLUDED.category,
       name_ar               = EXCLUDED.name_ar,
       allowed_account_types = EXCLUDED.allowed_account_types,
       posting_required      = EXCLUDED.posting_required,
       allow_shared_account  = EXCLUDED.allow_shared_account,
       is_core_required      = EXCLUDED.is_core_required,
       sort_order            = EXCLUDED.sort_order;


-- ============================================================================
-- 3) جدول ربط كل شركة بالوظائف: public.company_account_mappings
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.company_account_mappings (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    company_id  uuid NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
    role_key    varchar(60) NOT NULL REFERENCES public.account_roles(role_key) ON DELETE RESTRICT,
    account_id  uuid NOT NULL,
    status      varchar(20) NOT NULL DEFAULT 'active' CHECK (status IN ('draft', 'active', 'disabled')),
    approved_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
    approved_at timestamptz,
    notes       text,
    created_by  uuid REFERENCES public.users(id) ON DELETE SET NULL,
    updated_by  uuid REFERENCES public.users(id) ON DELETE SET NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    CONSTRAINT uq_cam_company_role UNIQUE (company_id, role_key),
    CONSTRAINT fk_cam_company_account FOREIGN KEY (company_id, account_id)
        REFERENCES public.chart_of_accounts(company_id, id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_cam_company_status ON public.company_account_mappings (company_id, status);
CREATE INDEX IF NOT EXISTS idx_cam_account ON public.company_account_mappings (account_id);

CREATE OR REPLACE FUNCTION public.fn_validate_company_account_mapping()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_role         RECORD;
    v_acc          RECORD;
    v_has_children boolean;
    v_conflict     text;
BEGIN
    NEW.role_key := UPPER(btrim(NEW.role_key));

    SELECT * INTO v_role FROM public.account_roles WHERE role_key = NEW.role_key;
    IF v_role IS NULL THEN
        RAISE EXCEPTION 'Unknown account role "%"', NEW.role_key;
    END IF;

    SELECT id, company_id, code, name, account_type, is_active
      INTO v_acc
      FROM public.chart_of_accounts
     WHERE id = NEW.account_id AND company_id = NEW.company_id;

    IF v_acc IS NULL THEN
        RAISE EXCEPTION 'Account % does not belong to company %', NEW.account_id, NEW.company_id;
    END IF;

    IF NEW.status = 'active' AND NOT v_acc.is_active THEN
        RAISE EXCEPTION 'Account "%" (%) is inactive and cannot be active-mapped to role "%"',
            v_acc.code, v_acc.name, NEW.role_key;
    END IF;

    IF NOT (v_acc.account_type = ANY(v_role.allowed_account_types)) THEN
        RAISE EXCEPTION 'Account "%" (%) has type "%", expected one of % for role "%"',
            v_acc.code, v_acc.name, v_acc.account_type, v_role.allowed_account_types, NEW.role_key;
    END IF;

    IF v_role.posting_required THEN
        SELECT EXISTS (
            SELECT 1 FROM public.chart_of_accounts WHERE parent_id = NEW.account_id
        ) INTO v_has_children;

        IF v_has_children THEN
            RAISE EXCEPTION 'Account "%" (%) has child accounts and cannot be mapped to postable role "%"',
                v_acc.code, v_acc.name, NEW.role_key;
        END IF;
    END IF;

    IF NEW.status = 'active' THEN
        IF NOT v_role.allow_shared_account THEN
            SELECT cam.role_key INTO v_conflict
              FROM public.company_account_mappings cam
             WHERE cam.company_id = NEW.company_id
               AND cam.account_id = NEW.account_id
               AND cam.role_key <> NEW.role_key
               AND cam.status = 'active'
             LIMIT 1;

            IF v_conflict IS NOT NULL THEN
                RAISE EXCEPTION 'Account "%" (%) is already mapped to role "%" and cannot be shared with "%"',
                    v_acc.code, v_acc.name, v_conflict, NEW.role_key;
            END IF;
        ELSE
            SELECT cam.role_key INTO v_conflict
              FROM public.company_account_mappings cam
              JOIN public.account_roles ar ON ar.role_key = cam.role_key
             WHERE cam.company_id = NEW.company_id
               AND cam.account_id = NEW.account_id
               AND cam.role_key <> NEW.role_key
               AND cam.status = 'active'
               AND ar.allow_shared_account = false
             LIMIT 1;

            IF v_conflict IS NOT NULL THEN
                RAISE EXCEPTION 'Account "%" (%) is exclusively mapped to role "%" and cannot be shared with "%"',
                    v_acc.code, v_acc.name, v_conflict, NEW.role_key;
            END IF;
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_cam_validate ON public.company_account_mappings;
CREATE TRIGGER trg_cam_validate
    BEFORE INSERT OR UPDATE ON public.company_account_mappings
    FOR EACH ROW EXECUTE FUNCTION public.fn_validate_company_account_mapping();

DROP TRIGGER IF EXISTS trg_cam_updated_at ON public.company_account_mappings;
CREATE TRIGGER trg_cam_updated_at
    BEFORE UPDATE ON public.company_account_mappings
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_cam_audit ON public.company_account_mappings;
CREATE TRIGGER trg_cam_audit
    AFTER INSERT OR UPDATE OR DELETE ON public.company_account_mappings
    FOR EACH ROW EXECUTE FUNCTION public.audit_trigger();


-- ============================================================================
-- 4) دالة الحل الصارمة: fn_resolve_account_role (بدون تخمين ولا إنشاء ولا بديل)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_resolve_account_role(
    p_company_id uuid,
    p_role_key   text
) RETURNS uuid
LANGUAGE plpgsql STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_role         RECORD;
    v_map          RECORD;
    v_acc          RECORD;
    v_has_children boolean;
    v_key          text := UPPER(btrim(COALESCE(p_role_key, '')));
BEGIN
    SELECT * INTO v_role FROM public.account_roles WHERE role_key = v_key;
    IF v_role IS NULL THEN
        RAISE EXCEPTION 'Unknown account role "%"', v_key;
    END IF;

    SELECT * INTO v_map
      FROM public.company_account_mappings
     WHERE company_id = p_company_id
       AND role_key = v_key;

    IF v_map IS NULL OR v_map.status <> 'active' THEN
        RAISE EXCEPTION 'Account role "%" (%) is not mapped/active for company %',
            v_key, v_role.name_ar, p_company_id;
    END IF;

    SELECT id, code, name, is_active INTO v_acc
      FROM public.chart_of_accounts
     WHERE id = v_map.account_id AND company_id = p_company_id;

    IF v_acc IS NULL THEN
        RAISE EXCEPTION 'Mapped account for role "%" not found', v_key;
    END IF;
    IF NOT v_acc.is_active THEN
        RAISE EXCEPTION 'Mapped account "%" (%) for role "%" (%) is inactive',
            v_acc.code, v_acc.name, v_key, v_role.name_ar;
    END IF;

    IF v_role.posting_required THEN
        SELECT EXISTS (
            SELECT 1 FROM public.chart_of_accounts WHERE parent_id = v_acc.id
        ) INTO v_has_children;

        IF v_has_children THEN
            RAISE EXCEPTION 'Mapped account "%" (%) for role "%" is a parent account (not postable)',
                v_acc.code, v_acc.name, v_key;
        END IF;
    END IF;

    RETURN v_acc.id;
END;
$$;


-- ============================================================================
-- 5) دالة Dry-Run للاقتراح والمراجعة فقط (لا تقترح 2120 لضريبة المدخلات/المخرجات)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.fn_suggest_company_account_mappings(p_company_id uuid)
RETURNS TABLE(
    role_key             varchar,
    role_name_ar         varchar,
    is_core_required     boolean,
    already_mapped_code  varchar,
    suggested_account_id uuid,
    suggested_code       varchar,
    suggested_name       varchar,
    suggested_type       varchar,
    match_reason         text
)
LANGUAGE sql STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
    WITH leaf_accounts AS (
        SELECT coa.id, coa.code, coa.name, coa.account_type
          FROM public.chart_of_accounts coa
         WHERE coa.company_id = p_company_id
           AND coa.is_active = true
           AND NOT EXISTS (
               SELECT 1 FROM public.chart_of_accounts ch WHERE ch.parent_id = coa.id
           )
    )
    SELECT ar.role_key,
           ar.name_ar,
           ar.is_core_required,
           cur.code AS already_mapped_code,
           cand.id  AS suggested_account_id,
           cand.code AS suggested_code,
           cand.name AS suggested_name,
           cand.account_type AS suggested_type,
           COALESCE(
               cand.reason,
               CASE
                   WHEN ar.role_key IN ('VAT_INPUT','VAT_OUTPUT')
                        AND EXISTS (SELECT 1 FROM leaf_accounts WHERE code IN ('2120','212'))
                   THEN 'needs_decision_unified_vat_only'
                   ELSE 'unmapped'
               END
           ) AS match_reason
      FROM public.account_roles ar
      LEFT JOIN public.company_account_mappings cam
        ON cam.company_id = p_company_id AND cam.role_key = ar.role_key
      LEFT JOIN public.chart_of_accounts cur
        ON cur.id = cam.account_id
      LEFT JOIN LATERAL (
          SELECT la.id, la.code, la.name, la.account_type,
                 CASE
                     WHEN ar.role_key IN ('SOCIAL_INSURANCE_PAYABLE','CUSTOMER_ADVANCE','EMPLOYEE_LOANS')
                     THEN 'code_and_name_match'
                     ELSE 'code_match'
                 END AS reason
            FROM leaf_accounts la
           WHERE la.account_type = ANY(ar.allowed_account_types)
             AND (
                 CASE ar.role_key
                     WHEN 'CASH_MAIN'                THEN la.code IN ('111101','1111')
                     WHEN 'BANK_DEFAULT'             THEN la.code IN ('1112')
                     WHEN 'CHEQUES_UNDER_COLLECTION' THEN la.code IN ('1123')
                     WHEN 'CHEQUES_PAYABLE'          THEN la.code IN ('2113')
                     WHEN 'ACCOUNTS_RECEIVABLE'      THEN la.code IN ('1120','1121','112')
                     WHEN 'ACCOUNTS_PAYABLE'         THEN la.code IN ('2110','2111','211')
                     WHEN 'CUSTOMER_ADVANCE'         THEN la.code = '2131' AND la.name ~ 'دفعات'
                     WHEN 'SUPPLIER_ADVANCE'         THEN la.code = '1129'
                     WHEN 'INVENTORY'                THEN la.code IN ('1130','113')
                     WHEN 'PREPAID_EXPENSES'         THEN la.code IN ('1140','116')
                     -- ضريبة المدخلات والمخرجات: حسابات صريحة فقط، بدون خلط مع 2120!
                     WHEN 'VAT_INPUT'                THEN la.code IN ('1141','114')
                     WHEN 'VAT_OUTPUT'               THEN la.code IN ('2141','213')
                     WHEN 'VAT_PAYABLE'              THEN la.code IN ('2120','212')
                     WHEN 'RETAINED_EARNINGS'        THEN la.code IN ('3200','3210','312')
                     WHEN 'SALES_REVENUE'            THEN la.code IN ('4100','411')
                     WHEN 'SERVICE_REVENUE'          THEN la.code IN ('4200','414')
                     WHEN 'SALES_DISCOUNT'           THEN la.code IN ('4900','519')
                     WHEN 'OTHER_REVENUE'            THEN la.code IN ('412','4100')
                     WHEN 'ASSET_SALE_GAIN'          THEN la.code IN ('4120','412')
                     WHEN 'COGS'                     THEN la.code IN ('5100','511')
                     WHEN 'INVENTORY_VARIANCE'       THEN la.code IN ('5180','518')
                     WHEN 'OTHER_EXPENSE'            THEN la.code IN ('5900','518')
                     WHEN 'SALARIES_EXPENSE'         THEN la.code IN ('5200','512')
                     WHEN 'ALLOWANCES_EXPENSE'       THEN la.code = '5210'
                     WHEN 'OVERTIME_EXPENSE'         THEN la.code = '5220'
                     WHEN 'BONUS_EXPENSE'            THEN la.code = '5230'
                     WHEN 'SOCIAL_INSURANCE_EXPENSE' THEN la.code = '5240'
                     WHEN 'SALARIES_PAYABLE'         THEN la.code IN ('2130','214')
                     WHEN 'SOCIAL_INSURANCE_PAYABLE' THEN la.code = '2131' AND la.name ~ 'تأمين'
                     WHEN 'INCOME_TAX_PAYABLE'       THEN la.code = '2132'
                     WHEN 'ACCRUED_EXPENSES'         THEN la.code = '2140'
                     WHEN 'EMPLOYEE_CUSTODY'         THEN la.code IN ('1150','1125')
                     WHEN 'EMPLOYEE_ADVANCES'        THEN la.code IN ('1151','1126')
                     WHEN 'EMPLOYEE_LOANS'           THEN la.code IN ('1152','1127') AND la.name ~ 'قروض'
                     WHEN 'CUSTODY_CONSUMED_EXPENSE' THEN la.code = '5182'
                     WHEN 'FIXED_ASSETS_DEFAULT'     THEN la.code IN ('1211','1210')
                     WHEN 'ACCUMULATED_DEPRECIATION' THEN la.code IN ('1221','1220')
                     WHEN 'DEPRECIATION_EXPENSE'     THEN la.code = '5250'
                     WHEN 'ASSET_SALE_LOSS'          THEN la.code = '5181'
                     WHEN 'WIP_INVENTORY'            THEN la.code = '1135'
                     WHEN 'MFG_OVERHEAD_OFFSET'      THEN la.code = '5122'
                     WHEN 'MFG_SCRAP_LOSS'           THEN la.code = '5125'
                     WHEN 'PROJECTS_REVENUE'         THEN la.code = '413'
                     WHEN 'PROJECTS_SUBCONTRACTOR_COST' THEN la.code = '5140'
                     WHEN 'PROJECTS_MATERIAL_COST'   THEN la.code = '5141'
                     WHEN 'CUSTOMER_RETENTION'       THEN la.code = '1127' AND la.name ~ 'ضمان'
                     WHEN 'SUBCONTRACTOR_RETENTION'  THEN la.code = '2127'
                     WHEN 'SUBCONTRACTOR_ADVANCE'    THEN la.code = '1128'
                     WHEN 'SERVICE_MATERIAL_COST'    THEN la.code = '5150'
                     ELSE false
                 END
             )
           ORDER BY length(la.code) DESC
           LIMIT 1
      ) cand ON true
     ORDER BY ar.sort_order;
$$;

COMMIT;