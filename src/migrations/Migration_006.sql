-- Migration 006: Protect Journal Entry Lines
-- Date: 2026-12-18
-- Purpose: Ensure all journal entries use valid, postable accounts from the correct company

BEGIN;

-- ============================================================================
-- Trigger function to validate journal_entry_lines
-- ============================================================================
CREATE OR REPLACE FUNCTION public.fn_validate_journal_entry_line()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
    v_account RECORD;
    v_je RECORD;
    v_child_count integer;
BEGIN
    -- Get the journal entry to find the company
    SELECT * INTO v_je
    FROM public.journal_entries
    WHERE id = NEW.journal_entry_id;
    
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Journal entry % not found', NEW.journal_entry_id;
    END IF;
    
    -- Get the account
    SELECT * INTO v_account
    FROM public.chart_of_accounts
    WHERE id = NEW.account_id;
    
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Account % not found', NEW.account_id;
    END IF;
    
    -- Validate: Account must belong to the same company as the journal entry
    IF v_account.company_id <> v_je.company_id THEN
        RAISE EXCEPTION 'Account % belongs to company %, but journal entry belongs to company %', 
            NEW.account_id, v_account.company_id, v_je.company_id;
    END IF;
    
    -- Validate: Account must be active
    IF NOT v_account.is_active THEN
        RAISE EXCEPTION 'Account % is inactive and cannot be used in journal entries', 
            NEW.account_id;
    END IF;
    
    -- Validate: Account must be postable (no children)
    SELECT COUNT(*) INTO v_child_count
    FROM public.chart_of_accounts
    WHERE parent_id = NEW.account_id
      AND company_id = v_account.company_id;
    
    IF v_child_count > 0 THEN
        RAISE EXCEPTION 'Account % has % children and cannot be used in journal entries (must be postable)', 
            NEW.account_id, v_child_count;
    END IF;
    
    RETURN NEW;
END;
$$;

-- ============================================================================
-- Create trigger (idempotent)
-- ============================================================================
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger 
        WHERE tgname = 'trg_validate_journal_entry_line' 
          AND tgrelid = 'public.journal_entry_lines'::regclass
    ) THEN
        CREATE TRIGGER trg_validate_journal_entry_line
            BEFORE INSERT OR UPDATE ON public.journal_entry_lines
            FOR EACH ROW
            EXECUTE FUNCTION public.fn_validate_journal_entry_line();
    END IF;
END $$;

COMMIT;