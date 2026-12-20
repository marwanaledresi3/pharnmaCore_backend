-- Migration 007: Fix Issues Found in Verification
-- Date: 2026-12-18
-- Purpose: Fix ambiguous column reference and update account types

BEGIN;

-- ============================================================================
-- PART 1: Fix SALES_REVENUE, COGS, and VAT_PAYABLE
-- ============================================================================
UPDATE public.account_roles
SET 
    allowed_account_types = CASE role_key
        WHEN 'SALES_REVENUE' THEN ARRAY['revenue', 'income']::text[]
        WHEN 'COGS' THEN ARRAY['expense', 'cogs']::text[]
        ELSE allowed_account_types
    END,
    allow_shared_account = CASE role_key
        WHEN 'VAT_PAYABLE' THEN false
        ELSE allow_shared_account
    END
WHERE role_key IN ('SALES_REVENUE', 'COGS', 'VAT_PAYABLE');

-- ============================================================================
-- PART 2: Fix fn_suggest_company_account_mappings - ambiguous column reference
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
    other_role_key text
)
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_role RECORD;
    v_current_mapping RECORD;
    v_candidate RECORD;
    v_child_count integer;
    v_other_mapping RECORD;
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
        SELECT * INTO v_current_mapping
        FROM public.company_account_mappings cam
        WHERE cam.company_id = p_company_id
          AND cam.role_key = v_role.role_key;  -- ← FIXED: use cam.role_key
        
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
        
        -- Find candidate accounts for suggestion
        FOR v_candidate IN
            SELECT 
                coa.id,
                coa.code,
                coa.name,
                coa.account_type,
                coa.is_active,
                (SELECT COUNT(*) FROM public.chart_of_accounts WHERE parent_id = coa.id AND company_id = p_company_id) as child_count
            FROM public.chart_of_accounts coa
            WHERE coa.company_id = p_company_id
              AND coa.is_active = true
              AND (v_role.allowed_account_types IS NULL 
                   OR array_length(v_role.allowed_account_types, 1) = 0 
                   OR coa.account_type = ANY(v_role.allowed_account_types))
            ORDER BY 
                CASE WHEN v_role.posting_required THEN 
                    (SELECT COUNT(*) FROM public.chart_of_accounts WHERE parent_id = coa.id AND company_id = p_company_id)
                ELSE 0 END ASC,
                coa.code ASC
            LIMIT 10
        LOOP
            -- Check if this account is already mapped to another role
            SELECT * INTO v_other_mapping
            FROM public.company_account_mappings cam
            WHERE cam.company_id = p_company_id
              AND cam.account_id = v_candidate.id
              AND cam.role_key <> v_role.role_key  -- ← FIXED: use cam.role_key
              AND cam.status = 'active';
            
            -- Build suggestion reason
            suggestion_reason := 'Active account';
            
            IF v_candidate.child_count = 0 THEN
                IF v_role.posting_required THEN
                    suggestion_reason := suggestion_reason || ', Postable (no children)';
                ELSE
                    suggestion_reason := suggestion_reason || ', No children';
                END IF;
                has_children := false;
            ELSE
                suggestion_reason := suggestion_reason || ', Has ' || v_candidate.child_count || ' children';
                IF v_role.posting_required THEN
                    suggestion_reason := suggestion_reason || ' (WARNING: not postable)';
                END IF;
                has_children := true;
            END IF;
            
            IF FOUND THEN
                suggestion_reason := suggestion_reason || ', Already mapped to ' || v_other_mapping.role_key;
                is_already_mapped_to_other_role := true;
                other_role_key := v_other_mapping.role_key;
            ELSE
                is_already_mapped_to_other_role := false;
                other_role_key := NULL;
            END IF;
            
            -- Return suggestion
            suggested_account_id := v_candidate.id;
            suggested_account_code := v_candidate.code;
            suggested_account_name := v_candidate.name;
            
            RETURN NEXT;
        END LOOP;
    END LOOP;
END;
$$;

COMMIT;