-- Migration 004: Prepare Missing Accounts for New Companies
-- Date: 2026-12-18
-- Purpose: Create missing tax accounts (1141, 2141) for the three new companies
-- Companies: بن سمير (a43ff47d), شركة محمد (5ccfb94a), شركة مخمد (d95efc06)

BEGIN;

DO $$
DECLARE
    v_cid uuid;
    v_1100 uuid;
    v_2100 uuid;
    v_1141_exists boolean;
    v_2141_exists boolean;
    v_company_name text;
BEGIN
    FOR v_cid, v_company_name IN
        SELECT id, name FROM public.companies
        WHERE id IN (
            'a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, -- بن سمير
            '5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, -- شركة محمد
            'd95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid  -- شركة مخمد
        )
    LOOP
        -- Find parent accounts
        SELECT id INTO v_1100 FROM public.chart_of_accounts
         WHERE company_id = v_cid AND code = '1100' AND is_active = true;
        
        SELECT id INTO v_2100 FROM public.chart_of_accounts
         WHERE company_id = v_cid AND code = '2100' AND is_active = true;
        
        IF v_1100 IS NULL THEN
            RAISE EXCEPTION 'Missing parent account 1100 for company % (%)', v_company_name, v_cid;
        END IF;
        
        IF v_2100 IS NULL THEN
            RAISE EXCEPTION 'Missing parent account 2100 for company % (%)', v_company_name, v_cid;
        END IF;
        
        -- Check if 1141 already exists
        SELECT EXISTS(
            SELECT 1 FROM public.chart_of_accounts
            WHERE company_id = v_cid AND code = '1141'
        ) INTO v_1141_exists;
        
        -- Check if 2141 already exists
        SELECT EXISTS(
            SELECT 1 FROM public.chart_of_accounts
            WHERE company_id = v_cid AND code = '2141'
        ) INTO v_2141_exists;
        
        -- Create 1141 (VAT Input) if missing
        IF NOT v_1141_exists THEN
            INSERT INTO public.chart_of_accounts 
                (id, company_id, code, name, account_type, parent_id, is_active, created_at)
            VALUES 
                (gen_random_uuid(), v_cid, '1141', 'ضريبة القيمة المضافة - مدخلات', 
                 'asset', v_1100, true, now());
            
            RAISE NOTICE 'Created account 1141 for company %', v_company_name;
        ELSE
            RAISE NOTICE 'Account 1141 already exists for company %', v_company_name;
        END IF;
        
        -- Create 2141 (VAT Output) if missing
        IF NOT v_2141_exists THEN
            INSERT INTO public.chart_of_accounts 
                (id, company_id, code, name, account_type, parent_id, is_active, created_at)
            VALUES 
                (gen_random_uuid(), v_cid, '2141', 'ضريبة القيمة المضافة - مخرجات', 
                 'liability', v_2100, true, now());
            
            RAISE NOTICE 'Created account 2141 for company %', v_company_name;
        ELSE
            RAISE NOTICE 'Account 2141 already exists for company %', v_company_name;
        END IF;
    END LOOP;
END $$;

COMMIT;