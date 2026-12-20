-- Migration 001: Setup Account Roles Dictionary
-- Date: 2026-12-18
-- Purpose: Configure account_roles with proper account types and policies

BEGIN;

UPDATE public.account_roles
SET 
    allowed_account_types = CASE role_key
        WHEN 'CASH_MAIN'           THEN ARRAY['asset']::text[]
        WHEN 'BANK_DEFAULT'        THEN ARRAY['asset']::text[]
        WHEN 'ACCOUNTS_RECEIVABLE' THEN ARRAY['asset']::text[]
        WHEN 'ACCOUNTS_PAYABLE'    THEN ARRAY['liability']::text[]
        WHEN 'INVENTORY'           THEN ARRAY['asset']::text[]
        WHEN 'VAT_INPUT'           THEN ARRAY['asset']::text[]
        WHEN 'VAT_OUTPUT'          THEN ARRAY['liability']::text[]
        WHEN 'VAT_PAYABLE'         THEN ARRAY['liability']::text[]
        WHEN 'SALES_REVENUE'       THEN ARRAY['revenue']::text[]
        WHEN 'COGS'                THEN ARRAY['expense']::text[]
        WHEN 'RETAINED_EARNINGS'   THEN ARRAY['equity']::text[]
        ELSE allowed_account_types
    END,
    allow_shared_account = CASE
        WHEN role_key IN ('VAT_INPUT', 'VAT_OUTPUT', 'INVENTORY') THEN false
        ELSE allow_shared_account
    END,
    posting_required = CASE role_key
        WHEN 'CASH_MAIN'           THEN true
        WHEN 'BANK_DEFAULT'        THEN true
        WHEN 'ACCOUNTS_RECEIVABLE' THEN true
        WHEN 'ACCOUNTS_PAYABLE'    THEN true
        WHEN 'INVENTORY'           THEN true
        WHEN 'VAT_INPUT'           THEN true
        WHEN 'VAT_OUTPUT'          THEN true
        WHEN 'VAT_PAYABLE'         THEN true
        WHEN 'SALES_REVENUE'       THEN true
        WHEN 'COGS'                THEN true
        WHEN 'RETAINED_EARNINGS'   THEN true
        ELSE posting_required
    END,
    is_core_required = CASE role_key
        WHEN 'CASH_MAIN'           THEN true
        WHEN 'BANK_DEFAULT'        THEN true
        WHEN 'ACCOUNTS_RECEIVABLE' THEN true
        WHEN 'ACCOUNTS_PAYABLE'    THEN true
        WHEN 'INVENTORY'           THEN true
        WHEN 'VAT_INPUT'           THEN true
        WHEN 'VAT_OUTPUT'          THEN true
        WHEN 'VAT_PAYABLE'         THEN false  -- Optional until tax settlement is proven
        WHEN 'SALES_REVENUE'       THEN true
        WHEN 'COGS'                THEN true
        WHEN 'RETAINED_EARNINGS'   THEN true
        ELSE is_core_required
    END;

COMMENT ON TABLE public.account_roles IS 'Dictionary of accounting roles - defines functional purposes for accounts across all companies';

COMMIT;