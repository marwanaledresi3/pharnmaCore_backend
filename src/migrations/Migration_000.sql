-- Migration 000: Add Account Mapping Permissions
-- Date: 2026-12-18
-- Purpose: Add four permissions to the dictionary
-- NOTE: Permissions are NOT granted to any role automatically.
--       Company owners will assign them via the UI.

BEGIN;

INSERT INTO public.permissions (id, code, name, module)
VALUES 
    (gen_random_uuid(), 'account_mappings.view',    'عرض ربط الحسابات',                'accounting'),
    (gen_random_uuid(), 'account_mappings.manage',  'إنشاء وتعديل الربط كمسودة draft', 'accounting'),
    (gen_random_uuid(), 'account_mappings.approve', 'اعتماد الربط وتحويله إلى active', 'accounting'),
    (gen_random_uuid(), 'account_mappings.disable', 'تعطيل الربط المعتمد',             'accounting')
ON CONFLICT (code) DO NOTHING;

COMMIT;