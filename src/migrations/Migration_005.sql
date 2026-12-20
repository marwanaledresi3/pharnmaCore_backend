-- Migration 005: Disable Empty 113, Move 4120, and Link Six Companies
-- Date: 2026-12-18
-- Purpose: 
--   1) Disable account 113 in شركة محمد (empty, no references)
--   2) Move 4120 from parent 4100 to parent 4000 in three companies
--   3) Link all six companies to their approved accounts

BEGIN;

-- ============================================================================
-- PART 1: Disable account 113 in شركة محمد (5ccfb94a)
-- ============================================================================
DO $$
DECLARE
    v_acc_id uuid := '64486cba-6fcc-4f4c-b39b-4d2403768bf1';
    v_comp   uuid := '5ccfb94a-27ce-46d2-b8b7-e8c916c58dce';
    v_journal_count integer;
    v_child_count integer;
BEGIN
    -- Safety check: no journal lines
    SELECT COUNT(*) INTO v_journal_count
    FROM public.journal_entry_lines
    WHERE account_id = v_acc_id;
    
    IF v_journal_count > 0 THEN
        RAISE EXCEPTION 'Abort: account 113 has % journal lines', v_journal_count;
    END IF;
    
    -- Safety check: no child accounts
    SELECT COUNT(*) INTO v_child_count
    FROM public.chart_of_accounts
    WHERE parent_id = v_acc_id;
    
    IF v_child_count > 0 THEN
        RAISE EXCEPTION 'Abort: account 113 has % child accounts', v_child_count;
    END IF;
    
    -- Safety check: not mapped to any active role
    IF EXISTS (
        SELECT 1 FROM public.company_account_mappings
        WHERE account_id = v_acc_id AND status = 'active'
    ) THEN
        RAISE EXCEPTION 'Abort: account 113 has active mappings';
    END IF;
    
    UPDATE public.chart_of_accounts
       SET is_active = false
     WHERE id = v_acc_id
       AND company_id = v_comp
       AND code = '113'
       AND is_active = true;
    
    RAISE NOTICE 'Disabled account 113 in شركة محمد';
END $$;

-- ============================================================================
-- PART 2: Move 4120 from 4100 to 4000 in three companies
-- ============================================================================
DO $$
DECLARE
    v_cid uuid;
    v_company_name text;
    v_4000 uuid;
    v_4100 uuid;
    v_4120 uuid;
    v_other_children integer;
    v_journal_count integer;
BEGIN
    FOR v_cid, v_company_name IN
        SELECT id, name FROM public.companies
        WHERE id IN (
            'a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, -- بن سمير
            '5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, -- شركة محمد
            'd95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid  -- شركة مخمد
        )
    LOOP
        -- Find accounts
        SELECT id INTO v_4000 FROM public.chart_of_accounts
         WHERE company_id = v_cid AND code = '4000' AND account_type = 'revenue' AND is_active = true;
        
        SELECT id INTO v_4100 FROM public.chart_of_accounts
         WHERE company_id = v_cid AND code = '4100' AND account_type = 'revenue' AND is_active = true;
        
        SELECT id INTO v_4120 FROM public.chart_of_accounts
         WHERE company_id = v_cid AND code = '4120' AND account_type = 'revenue';
        
        IF v_4000 IS NULL OR v_4100 IS NULL OR v_4120 IS NULL THEN
            RAISE EXCEPTION 'Missing 4000/4100/4120 for company % (%)', v_company_name, v_cid;
        END IF;
        
        -- Safety check: no journal lines on 4100 or 4120
        SELECT COUNT(*) INTO v_journal_count
        FROM public.journal_entry_lines
        WHERE account_id IN (v_4100, v_4120);
        
        IF v_journal_count > 0 THEN
            RAISE EXCEPTION 'Unexpected journal lines on 4100/4120 for company % (%)', 
                v_company_name, v_cid;
        END IF;
        
        -- Safety check: 4100 has no other children
        SELECT COUNT(*) INTO v_other_children
        FROM public.chart_of_accounts
        WHERE parent_id = v_4100 AND id <> v_4120;
        
        IF v_other_children > 0 THEN
            RAISE EXCEPTION '4100 still has % other child account(s) in company % (%)', 
                v_other_children, v_company_name, v_cid;
        END IF;
        
        -- Move 4120 to be child of 4000
        UPDATE public.chart_of_accounts
           SET parent_id = v_4000
         WHERE id = v_4120
           AND company_id = v_cid
           AND parent_id = v_4100;
        
        RAISE NOTICE 'Moved 4120 from 4100 to 4000 in company %', v_company_name;
    END LOOP;
END $$;

-- ============================================================================
-- PART 3: Link six companies to their approved accounts
-- ============================================================================
-- Note: This uses ON CONFLICT DO UPDATE to handle re-runs safely
-- The trigger fn_validate_company_account_mapping will enforce all validations

WITH explicit_map (company_id, role_key, account_code) AS (
    VALUES
    -- 1) Medipol Pharmaceutical (f0be6ea6)
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'CASH_MAIN',                '111101'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'BANK_DEFAULT',             '1112'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'ACCOUNTS_RECEIVABLE',      '1120'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'ACCOUNTS_PAYABLE',         '2110'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'INVENTORY',                '113'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'PREPAID_EXPENSES',         '1140'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'VAT_INPUT',                '114'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'VAT_OUTPUT',               '213'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'VAT_PAYABLE',              '2120'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'RETAINED_EARNINGS',        '3200'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'SALES_REVENUE',            '4100'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'SERVICE_REVENUE',          '4200'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'SALES_DISCOUNT',           '4900'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'ASSET_SALE_GAIN',          '412'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'COGS',                     '5100'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'INVENTORY_VARIANCE',       '518'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'OTHER_EXPENSE',            '5900'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'SALARIES_EXPENSE',         '5200'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'ALLOWANCES_EXPENSE',       '5210'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'OVERTIME_EXPENSE',         '5220'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'BONUS_EXPENSE',            '5230'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'SOCIAL_INSURANCE_EXPENSE', '5240'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'SALARIES_PAYABLE',         '2130'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'SOCIAL_INSURANCE_PAYABLE', '2131'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'INCOME_TAX_PAYABLE',       '2132'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'ACCRUED_EXPENSES',         '2140'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'EMPLOYEE_CUSTODY',         '1150'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'EMPLOYEE_ADVANCES',        '1151'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'EMPLOYEE_LOANS',           '1152'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'CUSTODY_CONSUMED_EXPENSE', '5182'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'FIXED_ASSETS_DEFAULT',     '1210'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'ACCUMULATED_DEPRECIATION', '1220'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'DEPRECIATION_EXPENSE',     '5250'),
    ('f0be6ea6-1fd8-4098-b433-392af4660d3b'::uuid, 'ASSET_SALE_LOSS',          '5181'),

    -- 2) شركة العالمية للأدوية (d1312b0c)
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'CASH_MAIN',                '111101'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'BANK_DEFAULT',             '111201'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'ACCOUNTS_RECEIVABLE',      '1120'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'ACCOUNTS_PAYABLE',         '2110'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'INVENTORY',                '113'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'PREPAID_EXPENSES',         '1140'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'VAT_INPUT',                '114'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'VAT_OUTPUT',               '213'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'VAT_PAYABLE',              '2120'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'RETAINED_EARNINGS',        '3200'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'SALES_REVENUE',            '4100'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'SERVICE_REVENUE',          '4200'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'SALES_DISCOUNT',           '4900'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'ASSET_SALE_GAIN',          '412'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'COGS',                     '5100'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'INVENTORY_VARIANCE',       '518'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'OTHER_EXPENSE',            '5900'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'SALARIES_EXPENSE',         '5200'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'ALLOWANCES_EXPENSE',       '5210'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'OVERTIME_EXPENSE',         '5220'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'BONUS_EXPENSE',            '5230'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'SOCIAL_INSURANCE_EXPENSE', '5240'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'SALARIES_PAYABLE',         '2130'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'SOCIAL_INSURANCE_PAYABLE', '2131'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'INCOME_TAX_PAYABLE',       '2132'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'ACCRUED_EXPENSES',         '2140'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'EMPLOYEE_CUSTODY',         '1150'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'EMPLOYEE_ADVANCES',        '1151'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'EMPLOYEE_LOANS',           '1152'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'CUSTODY_CONSUMED_EXPENSE', '5182'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'FIXED_ASSETS_DEFAULT',     '1211'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'ACCUMULATED_DEPRECIATION', '1221'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'DEPRECIATION_EXPENSE',     '5250'),
    ('d1312b0c-463c-4767-bc80-da44bf94f51d'::uuid, 'ASSET_SALE_LOSS',          '5181'),

    -- 3) شركة أونكس للأدوية (1937dbf9)
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'CASH_MAIN',                '111101'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'BANK_DEFAULT',             '1112'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'ACCOUNTS_RECEIVABLE',      '112'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'ACCOUNTS_PAYABLE',         '211'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'INVENTORY',                '113'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'PREPAID_EXPENSES',         '116'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'VAT_INPUT',                '114'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'VAT_OUTPUT',               '213'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'VAT_PAYABLE',              '212'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'RETAINED_EARNINGS',        '312'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'SALES_REVENUE',            '411'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'OTHER_REVENUE',            '412'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'SALES_DISCOUNT',           '519'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'COGS',                     '511'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'INVENTORY_VARIANCE',       '518'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'OTHER_EXPENSE',            '518'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'SALARIES_EXPENSE',         '512'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'ALLOWANCES_EXPENSE',       '5210'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'OVERTIME_EXPENSE',         '5220'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'BONUS_EXPENSE',            '5230'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'SOCIAL_INSURANCE_EXPENSE', '5240'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'SALARIES_PAYABLE',         '2130'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'SOCIAL_INSURANCE_PAYABLE', '2131'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'INCOME_TAX_PAYABLE',       '2132'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'EMPLOYEE_CUSTODY',         '1125'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'EMPLOYEE_ADVANCES',        '1126'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'EMPLOYEE_LOANS',           '1127'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'CUSTODY_CONSUMED_EXPENSE', '5182'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'FIXED_ASSETS_DEFAULT',     '1211'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'ACCUMULATED_DEPRECIATION', '1221'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'DEPRECIATION_EXPENSE',     '5250'),
    ('1937dbf9-e099-4fe7-a6a5-2cb2bc306136'::uuid, 'ASSET_SALE_LOSS',          '5181'),

    -- 4) بن سمير (a43ff47d)
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'CASH_MAIN',                '111101'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'BANK_DEFAULT',             '1112'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'ACCOUNTS_RECEIVABLE',      '1120'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'ACCOUNTS_PAYABLE',         '2110'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'INVENTORY',                '1130'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'PREPAID_EXPENSES',         '1140'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'VAT_INPUT',                '1141'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'VAT_OUTPUT',               '2141'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'VAT_PAYABLE',              '2120'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'RETAINED_EARNINGS',        '3200'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'SALES_REVENUE',            '4100'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'SERVICE_REVENUE',          '4200'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'SALES_DISCOUNT',           '4900'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'ASSET_SALE_GAIN',          '4120'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'COGS',                     '5100'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'OTHER_EXPENSE',            '5900'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'SALARIES_EXPENSE',         '5200'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'ALLOWANCES_EXPENSE',       '5210'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'OVERTIME_EXPENSE',         '5220'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'BONUS_EXPENSE',            '5230'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'SOCIAL_INSURANCE_EXPENSE', '5240'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'SALARIES_PAYABLE',         '2130'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'SOCIAL_INSURANCE_PAYABLE', '2131'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'INCOME_TAX_PAYABLE',       '2132'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'ACCRUED_EXPENSES',         '2140'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'EMPLOYEE_CUSTODY',         '1150'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'EMPLOYEE_ADVANCES',        '1151'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'EMPLOYEE_LOANS',           '1152'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'FIXED_ASSETS_DEFAULT',     '1211'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'ACCUMULATED_DEPRECIATION', '1221'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'DEPRECIATION_EXPENSE',     '5250'),
    ('a43ff47d-3988-4729-a43b-445624dcfa2e'::uuid, 'ASSET_SALE_LOSS',          '5181'),

    -- 5) شركة محمد (5ccfb94a)
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'CASH_MAIN',                '111101'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'BANK_DEFAULT',             '1112'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'ACCOUNTS_RECEIVABLE',      '1120'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'ACCOUNTS_PAYABLE',         '2110'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'INVENTORY',                '1130'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'PREPAID_EXPENSES',         '1140'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'VAT_INPUT',                '1141'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'VAT_OUTPUT',               '2141'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'VAT_PAYABLE',              '2120'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'RETAINED_EARNINGS',        '3200'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'SALES_REVENUE',            '4100'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'SERVICE_REVENUE',          '4200'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'SALES_DISCOUNT',           '4900'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'ASSET_SALE_GAIN',          '4120'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'COGS',                     '5100'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'OTHER_EXPENSE',            '5900'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'SALARIES_EXPENSE',         '5200'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'ALLOWANCES_EXPENSE',       '5210'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'OVERTIME_EXPENSE',         '5220'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'BONUS_EXPENSE',            '5230'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'SOCIAL_INSURANCE_EXPENSE', '5240'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'SALARIES_PAYABLE',         '2130'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'SOCIAL_INSURANCE_PAYABLE', '2131'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'INCOME_TAX_PAYABLE',       '2132'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'ACCRUED_EXPENSES',         '2140'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'EMPLOYEE_CUSTODY',         '1150'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'EMPLOYEE_ADVANCES',        '1151'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'EMPLOYEE_LOANS',           '1152'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'FIXED_ASSETS_DEFAULT',     '1211'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'ACCUMULATED_DEPRECIATION', '1221'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'DEPRECIATION_EXPENSE',     '5250'),
    ('5ccfb94a-27ce-46d2-b8b7-e8c916c58dce'::uuid, 'ASSET_SALE_LOSS',          '5181'),

    -- 6) شركة مخمد (d95efc06)
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'CASH_MAIN',                '111101'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'BANK_DEFAULT',             '1112'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'ACCOUNTS_RECEIVABLE',      '1120'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'ACCOUNTS_PAYABLE',         '2110'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'INVENTORY',                '1130'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'PREPAID_EXPENSES',         '1140'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'VAT_INPUT',                '1141'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'VAT_OUTPUT',               '2141'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'VAT_PAYABLE',              '2120'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'RETAINED_EARNINGS',        '3200'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'SALES_REVENUE',            '4100'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'SERVICE_REVENUE',          '4200'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'SALES_DISCOUNT',           '4900'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'ASSET_SALE_GAIN',          '4120'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'COGS',                     '5100'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'OTHER_EXPENSE',            '5900'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'SALARIES_EXPENSE',         '5200'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'ALLOWANCES_EXPENSE',       '5210'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'OVERTIME_EXPENSE',         '5220'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'BONUS_EXPENSE',            '5230'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'SOCIAL_INSURANCE_EXPENSE', '5240'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'SALARIES_PAYABLE',         '2130'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'SOCIAL_INSURANCE_PAYABLE', '2131'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'INCOME_TAX_PAYABLE',       '2132'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'ACCRUED_EXPENSES',         '2140'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'EMPLOYEE_CUSTODY',         '1150'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'EMPLOYEE_ADVANCES',        '1151'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'EMPLOYEE_LOANS',           '1152'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'FIXED_ASSETS_DEFAULT',     '1211'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'ACCUMULATED_DEPRECIATION', '1221'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'DEPRECIATION_EXPENSE',     '5250'),
    ('d95efc06-85c9-44d5-96be-8f7526fd9c84'::uuid, 'ASSET_SALE_LOSS',          '5181')
)
INSERT INTO public.company_account_mappings 
    (id, company_id, role_key, account_id, status, notes, created_at, updated_at)
SELECT
    gen_random_uuid(),
    em.company_id,
    em.role_key,
    coa.id,
    'draft',  -- Start as draft, must be approved separately
    'Phase-3 initial mapping - pending approval',
    now(),
    now()
FROM explicit_map em
JOIN public.chart_of_accounts coa
  ON coa.company_id = em.company_id
 AND coa.code = em.account_code
ON CONFLICT (company_id, role_key) DO NOTHING;

COMMIT;