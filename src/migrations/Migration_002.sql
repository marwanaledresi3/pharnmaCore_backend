-- Migration 002: Complete Mapping Safety with Permission Checks
-- Date: 2026-12-18

BEGIN;

-- ============================================================================
-- PART 1: Helper function to check user permission for a specific company
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_check_user_permission(
    p_user_id uuid,
    p_company_id uuid,
    p_permission_code text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    IF p_user_id IS NULL OR p_company_id IS NULL OR p_permission_code IS NULL THEN
        RETURN false;
    END IF;
    
    RETURN EXISTS(
        SELECT 1
        FROM public.users u
        JOIN public.user_roles ur ON ur.user_id = u.id
        JOIN public.roles r ON r.id = ur.role_id
        JOIN public.role_permissions rp ON rp.role_id = r.id
        JOIN public.permissions p ON p.id = rp.permission_id
        WHERE u.id = p_user_id
          AND u.is_active = true
          AND u.company_id = p_company_id
          AND r.company_id = p_company_id
          AND p.code = p_permission_code
    );
END;
$$;

-- ============================================================================
-- PART 2: Main validation trigger for company_account_mappings
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_validate_company_account_mapping()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_account RECORD;
    v_role RECORD;
    v_child_count integer;
    v_existing_mapping RECORD;
    v_current_user_id uuid;
BEGIN
    -- Get account details
    SELECT * INTO v_account
    FROM public.chart_of_accounts
    WHERE id = NEW.account_id;
    
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Account % not found', NEW.account_id;
    END IF;
    
    -- Get role details
    SELECT * INTO v_role
    FROM public.account_roles
    WHERE role_key = NEW.role_key;
    
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Role % not found', NEW.role_key;
    END IF;
    
    -- Account must belong to the same company
    IF v_account.company_id <> NEW.company_id THEN
        RAISE EXCEPTION 'Account % does not belong to company %', NEW.account_id, NEW.company_id;
    END IF;
    
    -- Account type must match role's allowed types
    IF v_role.allowed_account_types IS NOT NULL 
       AND array_length(v_role.allowed_account_types, 1) > 0
       AND NOT (v_account.account_type = ANY(v_role.allowed_account_types)) THEN
        RAISE EXCEPTION 'Account type % not allowed for role % (allowed: %)', 
            v_account.account_type, NEW.role_key, v_role.allowed_account_types;
    END IF;
    
    -- Account must be postable if role requires it
    IF v_role.posting_required THEN
        SELECT COUNT(*) INTO v_child_count
        FROM public.chart_of_accounts
        WHERE parent_id = NEW.account_id
          AND company_id = NEW.company_id;
        
        IF v_child_count > 0 THEN
            RAISE EXCEPTION 'Account % has % child accounts and cannot be used for postable role %', 
                NEW.account_id, v_child_count, NEW.role_key;
        END IF;
    END IF;
    
    -- Check sharing policy
    IF NOT v_role.allow_shared_account THEN
        SELECT * INTO v_existing_mapping
        FROM public.company_account_mappings
        WHERE company_id = NEW.company_id
          AND account_id = NEW.account_id
          AND role_key <> NEW.role_key
          AND status = 'active';
        
        IF FOUND THEN
            RAISE EXCEPTION 'Account % is already mapped to role % and role % does not allow sharing', 
                NEW.account_id, v_existing_mapping.role_key, NEW.role_key;
        END IF;
    END IF;
    
    -- INSERT: Allow without user for draft status (for migrations)
    IF TG_OP = 'INSERT' THEN
        IF NEW.status = 'active' THEN
            RAISE EXCEPTION 'Cannot create mapping directly as active. Create as draft first.';
        END IF;
        
        v_current_user_id := current_setting('app.current_user_id', true)::uuid;
        
        IF v_current_user_id IS NOT NULL THEN
            IF NOT public.fn_check_user_permission(v_current_user_id, NEW.company_id, 'account_mappings.manage') THEN
                RAISE EXCEPTION 'User does not have account_mappings.manage permission';
            END IF;
            NEW.created_by := v_current_user_id;
            NEW.updated_by := v_current_user_id;
        END IF;
    END IF;
    
    -- UPDATE: Require user for all updates
    IF TG_OP = 'UPDATE' THEN
        v_current_user_id := current_setting('app.current_user_id', true)::uuid;
        
        IF v_current_user_id IS NULL THEN
            RAISE EXCEPTION 'Cannot modify account mappings without authenticated user';
        END IF;
        
        NEW.updated_by := v_current_user_id;
        
        -- Transition to active requires approve permission
        IF OLD.status <> 'active' AND NEW.status = 'active' THEN
            IF NOT v_account.is_active THEN
                RAISE EXCEPTION 'Cannot activate mapping for inactive account %', NEW.account_id;
            END IF;
            
            IF NOT public.fn_check_user_permission(v_current_user_id, NEW.company_id, 'account_mappings.approve') THEN
                RAISE EXCEPTION 'User does not have account_mappings.approve permission';
            END IF;
            
            IF NEW.approved_by IS NULL THEN
                RAISE EXCEPTION 'approved_by is required when activating mapping';
            END IF;
            
            IF NEW.approved_by <> v_current_user_id THEN
                RAISE EXCEPTION 'approved_by must match the authenticated user';
            END IF;
            
            IF NEW.approved_at IS NULL THEN
                NEW.approved_at := now();
            END IF;
        END IF;
        
        -- Prevent modifying approval fields after activation
        IF OLD.status = 'active' THEN
            IF OLD.approved_by IS NOT NULL AND NEW.approved_by <> OLD.approved_by THEN
                RAISE EXCEPTION 'Cannot change approved_by after activation';
            END IF;
            
            IF OLD.approved_at IS NOT NULL AND NEW.approved_at <> OLD.approved_at THEN
                RAISE EXCEPTION 'Cannot change approved_at after activation';
            END IF;
        END IF;
        
        -- Transition from active requires disable permission
        IF OLD.status = 'active' AND NEW.status <> 'active' THEN
            IF NOT public.fn_check_user_permission(v_current_user_id, NEW.company_id, 'account_mappings.disable') THEN
                RAISE EXCEPTION 'User does not have account_mappings.disable permission';
            END IF;
            
            NEW.approved_by := NULL;
            NEW.approved_at := NULL;
        END IF;
        
        -- Draft modifications require manage permission
        IF OLD.status = 'draft' OR NEW.status = 'draft' THEN
            IF NOT public.fn_check_user_permission(v_current_user_id, NEW.company_id, 'account_mappings.manage') THEN
                RAISE EXCEPTION 'User does not have account_mappings.manage permission';
            END IF;
        END IF;
    END IF;
    
    RETURN NEW;
END;
$$;

-- ============================================================================
-- PART 3: Protection trigger for chart_of_accounts
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_protect_linked_accounts()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_active_mapping_count integer;
    v_child_count integer;
    v_postable_mapping_count integer;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.parent_id IS NOT NULL THEN
            SELECT COUNT(*) INTO v_postable_mapping_count
            FROM public.company_account_mappings cam
            JOIN public.account_roles ar ON ar.role_key = cam.role_key
            WHERE cam.account_id = NEW.parent_id
              AND cam.status = 'active'
              AND ar.posting_required = true;
            
            IF v_postable_mapping_count > 0 THEN
                RAISE EXCEPTION 'Cannot add child to account % - it has active postable mappings', 
                    NEW.parent_id;
            END IF;
            
            IF NOT EXISTS (
                SELECT 1 FROM public.chart_of_accounts 
                WHERE id = NEW.parent_id AND company_id = NEW.company_id
            ) THEN
                RAISE EXCEPTION 'Parent account % does not belong to company %', 
                    NEW.parent_id, NEW.company_id;
            END IF;
        END IF;
    END IF;
    
    IF TG_OP = 'UPDATE' THEN
        IF OLD.company_id <> NEW.company_id THEN
            RAISE EXCEPTION 'Cannot change company_id for account %', NEW.id;
        END IF;
        
        SELECT COUNT(*) INTO v_active_mapping_count
        FROM public.company_account_mappings
        WHERE account_id = NEW.id AND status = 'active';
        
        IF v_active_mapping_count > 0 THEN
            IF OLD.is_active = true AND NEW.is_active = false THEN
                RAISE EXCEPTION 'Cannot deactivate account % - it has active mappings', NEW.id;
            END IF;
            
            IF OLD.account_type <> NEW.account_type THEN
                RAISE EXCEPTION 'Cannot change account type for account % - it has active mappings', NEW.id;
            END IF;
        END IF;
        
        SELECT COUNT(*) INTO v_postable_mapping_count
        FROM public.company_account_mappings cam
        JOIN public.account_roles ar ON ar.role_key = cam.role_key
        WHERE cam.account_id = NEW.id
          AND cam.status = 'active'
          AND ar.posting_required = true;
        
        IF v_postable_mapping_count > 0 THEN
            SELECT COUNT(*) INTO v_child_count
            FROM public.chart_of_accounts
            WHERE parent_id = NEW.id AND company_id = NEW.company_id;
            
            IF v_child_count > 0 THEN
                RAISE EXCEPTION 'Account % has children and cannot remain mapped as postable', NEW.id;
            END IF;
            
            IF OLD.parent_id IS NULL AND NEW.parent_id IS NOT NULL THEN
                RAISE EXCEPTION 'Cannot make account % a child - it has active postable mappings', NEW.id;
            END IF;
        END IF;
        
        IF NEW.parent_id IS NOT NULL AND (OLD.parent_id IS NULL OR OLD.parent_id <> NEW.parent_id) THEN
            SELECT COUNT(*) INTO v_postable_mapping_count
            FROM public.company_account_mappings cam
            JOIN public.account_roles ar ON ar.role_key = cam.role_key
            WHERE cam.account_id = NEW.parent_id
              AND cam.status = 'active'
              AND ar.posting_required = true;
            
            IF v_postable_mapping_count > 0 THEN
                RAISE EXCEPTION 'Cannot move account % under parent % - parent has active postable mappings', 
                    NEW.id, NEW.parent_id;
            END IF;
            
            IF NOT EXISTS (
                SELECT 1 FROM public.chart_of_accounts 
                WHERE id = NEW.parent_id AND company_id = NEW.company_id
            ) THEN
                RAISE EXCEPTION 'New parent account % does not belong to company %', 
                    NEW.parent_id, NEW.company_id;
            END IF;
        END IF;
    END IF;
    
    RETURN NEW;
END;
$$;

-- ============================================================================
-- PART 4: Ensure triggers exist
-- ============================================================================
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger 
        WHERE tgname = 'trg_cam_validate' 
          AND tgrelid = 'public.company_account_mappings'::regclass
    ) THEN
        CREATE TRIGGER trg_cam_validate
            BEFORE INSERT OR UPDATE ON public.company_account_mappings
            FOR EACH ROW
            EXECUTE FUNCTION public.fn_validate_company_account_mapping();
    END IF;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger 
        WHERE tgname = 'trg_protect_linked_accounts' 
          AND tgrelid = 'public.chart_of_accounts'::regclass
    ) THEN
        CREATE TRIGGER trg_protect_linked_accounts
            BEFORE INSERT OR UPDATE ON public.chart_of_accounts
            FOR EACH ROW
            EXECUTE FUNCTION public.fn_protect_linked_accounts();
    END IF;
END $$;

COMMIT;