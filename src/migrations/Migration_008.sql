-- Migration 008: Improve Suggestion Function with Approved Candidates
-- Date: 2026-12-18
-- Purpose: 
--   1) Create table of approved candidate codes per role
--   2) Rewrite suggestion function to use approved candidates only
--   3) Respect sharing policy between roles
--   4) Avoid suggesting accounts mapped to exclusive roles

BEGIN;

-- ============================================================================
-- PART 1: Create approved candidates table
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.account_role_suggested_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    role_key text NOT NULL REFERENCES public.account_roles(role_key) ON DELETE CASCADE,
    code_pattern text NOT NULL,  -- e.g., '1111%', '1112%', '1130'
    priority integer NOT NULL DEFAULT 100,  -- Lower = higher priority
    description text,
    created_at timestamptz DEFAULT now(),
    
    UNIQUE (role_key, code_pattern)
);

COMMENT ON TABLE public.account_role_suggested_codes IS 
    'Approved candidate account code patterns for each accounting role. Used by fn_suggest_company_account_mappings to avoid random suggestions.';

-- ============================================================================
-- PART 2: Insert approved candidates based on verified chart of accounts
-- ============================================================================
INSERT INTO public.account_role_suggested_codes (role_key, code_pattern, priority, description) VALUES
-- CASH_MAIN: الصندوق الرئيسي
('CASH_MAIN', '111101', 10, 'الصندوق الرئيسي'),
('CASH_MAIN', '1111%', 20, 'حسابات الصناديق'),

-- BANK_DEFAULT: البنوك
('BANK_DEFAULT', '111201', 10, 'حساب بنكي محدد'),
('BANK_DEFAULT', '1112%', 20, 'حسابات البنوك'),

-- ACCOUNTS_RECEIVABLE: الذمم المدينة
('ACCOUNTS_RECEIVABLE', '1120', 10, 'الذمم المدينة (العملاء)'),
('ACCOUNTS_RECEIVABLE', '112', 20, 'حسابات الذمم المدينة'),

-- ACCOUNTS_PAYABLE: الذمم الدائنة
('ACCOUNTS_PAYABLE', '2110', 10, 'الذمم الدائنة (الموردون)'),
('ACCOUNTS_PAYABLE', '211', 20, 'حسابات الذمم الدائنة'),

-- INVENTORY: المخزون
('INVENTORY', '1130', 10, 'المخزون'),
('INVENTORY', '113', 20, 'حساب المخزون'),

-- VAT_INPUT: ضريبة المدخلات
('VAT_INPUT', '1141', 10, 'ضريبة القيمة المضافة - مدخلات'),
('VAT_INPUT', '114', 20, 'ضريبة المدخلات'),

-- VAT_OUTPUT: ضريبة المخرجات
('VAT_OUTPUT', '2141', 10, 'ضريبة القيمة المضافة - مخرجات'),
('VAT_OUTPUT', '213', 20, 'ضريبة المخرجات'),

-- VAT_PAYABLE: ضريبة مستحقة الدفع
('VAT_PAYABLE', '2120', 10, 'ضريبة القيمة المضافة المستحقة'),
('VAT_PAYABLE', '212', 20, 'ضريبة مستحقة الدفع'),

-- RETAINED_EARNINGS: الأرباح المحتجزة
('RETAINED_EARNINGS', '3200', 10, 'الأرباح المحتجزة'),
('RETAINED_EARNINGS', '312', 20, 'الأرباح المحتجزة (أونكس)'),

-- SALES_REVENUE: إيرادات المبيعات
('SALES_REVENUE', '4100', 10, 'إيرادات المبيعات'),
('SALES_REVENUE', '411', 20, 'إيرادات المبيعات (أونكس)'),

-- COGS: تكلفة البضاعة المباعة
('COGS', '5100', 10, 'تكلفة المبيعات (COGS)'),
('COGS', '511', 20, 'تكلفة المبيعات (أونكس)'),

-- SALARIES_EXPENSE: الرواتب
('SALARIES_EXPENSE', '5200', 10, 'الرواتب والأجور'),
('SALARIES_EXPENSE', '512', 20, 'رواتب وأجور (أونكس)'),

-- SALARIES_PAYABLE: الرواتب المستحقة
('SALARIES_PAYABLE', '2130', 10, 'الرواتب المستحقة'),

-- SOCIAL_INSURANCE_PAYABLE: التأمينات المستحقة
('SOCIAL_INSURANCE_PAYABLE', '2131', 10, 'تأمينات اجتماعية مستحقة'),

-- SOCIAL_INSURANCE_EXPENSE: التأمينات (حصة الشركة)
('SOCIAL_INSURANCE_EXPENSE', '5240', 10, 'تأمينات اجتماعية (حصة الشركة)'),

-- INCOME_TAX_PAYABLE: ضريبة الدخل المستحقة
('INCOME_TAX_PAYABLE', '2132', 10, 'ضريبة دخل مستحقة'),

-- ACCRUED_EXPENSES: مصروفات مستحقة
('ACCRUED_EXPENSES', '2140', 10, 'مصروفات مستحقة الدفع'),

-- PREPAID_EXPENSES: مصروفات مدفوعة مقدماً
('PREPAID_EXPENSES', '1140', 10, 'مصروفات مدفوعة مقدماً'),
('PREPAID_EXPENSES', '116', 20, 'مصروفات مدفوعة مقدماً (أونكس)'),

-- FIXED_ASSETS_DEFAULT: الأصول الثابتة
('FIXED_ASSETS_DEFAULT', '1210', 10, 'الأثاث والمعدات'),
('FIXED_ASSETS_DEFAULT', '1211', 20, 'الأصول الثابتة'),

-- ACCUMULATED_DEPRECIATION: مجمع الإهلاك
('ACCUMULATED_DEPRECIATION', '1220', 10, 'مجمع إهلاك الأثاث والمعدات'),
('ACCUMULATED_DEPRECIATION', '1221', 20, 'مجمع إهلاك'),

-- DEPRECIATION_EXPENSE: مصروف الإهلاك
('DEPRECIATION_EXPENSE', '5250', 10, 'مصروف الإهلاك'),

-- ALLOWANCES_EXPENSE: البدلات
('ALLOWANCES_EXPENSE', '5210', 10, 'بدلات'),

-- OVERTIME_EXPENSE: العمل الإضافي
('OVERTIME_EXPENSE', '5220', 10, 'عمل إضافي'),

-- BONUS_EXPENSE: المكافآت
('BONUS_EXPENSE', '5230', 10, 'مكافآت'),

-- EMPLOYEE_CUSTODY: عهود الموظفين
('EMPLOYEE_CUSTODY', '1150', 10, 'ذمم الموظفين - عهد'),
('EMPLOYEE_CUSTODY', '1125', 20, 'ذمم الموظفين - عهد (أونكس)'),

-- EMPLOYEE_ADVANCES: سلف الموظفين
('EMPLOYEE_ADVANCES', '1151', 10, 'ذمم الموظفين - سلف'),
('EMPLOYEE_ADVANCES', '1126', 20, 'ذمم الموظفين - سلف (أونكس)'),

-- EMPLOYEE_LOANS: قروض الموظفين
('EMPLOYEE_LOANS', '1152', 10, 'ذمم الموظفين - قروض'),
('EMPLOYEE_LOANS', '1127', 20, 'ذمم الموظفين - قروض (أونكس)'),

-- OTHER_EXPENSE: مصروفات أخرى
('OTHER_EXPENSE', '5900', 10, 'مصروفات متنوعة'),

-- SALES_DISCOUNT: خصم المبيعات
('SALES_DISCOUNT', '4900', 10, 'خصم المبيعات'),
('SALES_DISCOUNT', '519', 20, 'خصم مبيعات (أونكس)'),

-- SERVICE_REVENUE: إيرادات الخدمات
('SERVICE_REVENUE', '4200', 10, 'إيرادات الخدمات'),

-- OTHER_REVENUE: إيرادات أخرى
('OTHER_REVENUE', '412', 10, 'إيرادات أخرى'),

-- ASSET_SALE_GAIN: أرباح بيع الأصول
('ASSET_SALE_GAIN', '412', 10, 'أرباح بيع أصول'),
('ASSET_SALE_GAIN', '4120', 20, 'أرباح بيع أصول'),

-- ASSET_SALE_LOSS: خسائر بيع الأصول
('ASSET_SALE_LOSS', '5181', 10, 'خسائر بيع/استبعاد أصول'),

-- INVENTORY_VARIANCE: فروق المخزون
('INVENTORY_VARIANCE', '518', 10, 'فروق المخزون'),

-- CUSTODY_CONSUMED_EXPENSE: عهود مستهلكة
('CUSTODY_CONSUMED_EXPENSE', '5182', 10, 'عهود مستهلكة')
ON CONFLICT (role_key, code_pattern) DO NOTHING;

-- ============================================================================
-- PART 3: Rewrite suggestion function
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_suggest_company_account_mappings(
    p_company_id uuid
)
RETURNS TABLE (
    role_key text,
    role_description text,
    current_mapping_status text,
    current_account_id uuid,
    current_account_code text,
    current_account_name text,
    suggested_account_id uuid,
    suggested_account_code text,
    suggested_account_name text,
    suggestion_reason text,
    has_children boolean,
    is_already_mapped_to_other_role boolean,
    other_role_key text,
    is_approved_candidate boolean,
    priority integer
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_role RECORD;
    v_current_mapping RECORD;
    v_candidate RECORD;
    v_other_mapping RECORD;
    v_other_role RECORD;
    v_can_share boolean;
BEGIN
    -- Validate company exists
    IF NOT EXISTS (SELECT 1 FROM public.companies WHERE id = p_company_id) THEN
        RAISE EXCEPTION 'Company % not found', p_company_id;
    END IF;
    
    FOR v_role IN 
        SELECT * FROM public.account_roles 
        ORDER BY sort_order
    LOOP
        -- Check current mapping status
        SELECT cam.status, cam.account_id INTO v_current_mapping
        FROM public.company_account_mappings cam
        WHERE cam.company_id = p_company_id
          AND cam.role_key = v_role.role_key;
        
        -- Set current mapping info
        IF FOUND THEN
            current_mapping_status := v_current_mapping.status;
            current_account_id := v_current_mapping.account_id;
            
            SELECT coa.code, coa.name INTO current_account_code, current_account_name
            FROM public.chart_of_accounts coa
            WHERE coa.id = v_current_mapping.account_id;
        ELSE
            current_mapping_status := 'not_mapped';
            current_account_id := NULL;
            current_account_code := NULL;
            current_account_name := NULL;
        END IF;
        
        -- Set role info
        role_key := v_role.role_key;
        role_description := v_role.description;
        is_approved_candidate := true;
        
        -- Find candidate accounts using approved codes ONLY
        FOR v_candidate IN
            SELECT 
                coa.id,
                coa.code,
                coa.name,
                coa.account_type,
                coa.is_active,
                arc.priority,
                arc.description AS candidate_description,
                (SELECT COUNT(*) FROM public.chart_of_accounts 
                 WHERE parent_id = coa.id AND company_id = p_company_id) as child_count
            FROM public.chart_of_accounts coa
            JOIN public.account_role_suggested_codes arc 
                ON arc.role_key = v_role.role_key
                AND coa.code LIKE arc.code_pattern
            WHERE coa.company_id = p_company_id
              AND coa.is_active = true
              AND (v_role.allowed_account_types IS NULL 
                   OR array_length(v_role.allowed_account_types, 1) = 0 
                   OR coa.account_type = ANY(v_role.allowed_account_types))
            ORDER BY 
                arc.priority ASC,
                coa.code ASC
        LOOP
            -- Check if this account is already mapped to another role
            SELECT cam.role_key INTO v_other_mapping
            FROM public.company_account_mappings cam
            WHERE cam.company_id = p_company_id
              AND cam.account_id = v_candidate.id
              AND cam.role_key <> v_role.role_key
              AND cam.status = 'active';
            
            -- Determine if sharing is allowed
            IF FOUND THEN
                -- Get the other role's sharing policy
                SELECT ar.allow_shared_account INTO v_other_role
                FROM public.account_roles ar
                WHERE ar.role_key = v_other_mapping.role_key;
                
                -- Both roles must allow sharing
                IF v_other_role.allow_shared_account AND v_role.allow_shared_account THEN
                    is_already_mapped_to_other_role := true;
                    other_role_key := v_other_mapping.role_key;
                ELSE
                    -- Sharing not allowed - skip this candidate
                    CONTINUE;
                END IF;
            ELSE
                is_already_mapped_to_other_role := false;
                other_role_key := NULL;
            END IF;
            
            -- Build suggestion reason
            suggestion_reason := 'مرشح معتمد: ' || COALESCE(v_candidate.candidate_description, '');
            
            IF v_candidate.child_count = 0 THEN
                IF v_role.posting_required THEN
                    suggestion_reason := suggestion_reason || '، قابل للترحيل';
                END IF;
                has_children := false;
            ELSE
                suggestion_reason := suggestion_reason || '، لديه ' || v_candidate.child_count || ' حساب فرعي';
                IF v_role.posting_required THEN
                    suggestion_reason := suggestion_reason || ' (تحذير: غير قابل للترحيل)';
                END IF;
                has_children := true;
            END IF;
            
            IF is_already_mapped_to_other_role THEN
                suggestion_reason := suggestion_reason || '، مشترك مع ' || other_role_key;
            END IF;
            
            -- Return suggestion
            suggested_account_id := v_candidate.id;
            suggested_account_code := v_candidate.code;
            suggested_account_name := v_candidate.name;
            priority := v_candidate.priority;
            
            RETURN NEXT;
        END LOOP;
    END LOOP;
END;
$$;

COMMIT;