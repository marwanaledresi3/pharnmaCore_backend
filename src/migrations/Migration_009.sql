-- Migration 009: Add CASH_IN_TRANSIT Role
-- Date: 2026-12-18
-- Purpose: Add role for cash/bank transfers in transit

BEGIN;

-- 1. Insert the new role
INSERT INTO public.account_roles (
    role_key,
    category,
    name_ar,
    description,
    allowed_account_types,
    posting_required,
    allow_shared_account,
    is_core_required,
    sort_order,
    created_at
) VALUES (
    'CASH_IN_TRANSIT',
    'asset',
    'تحويلات نقدية في الطريق',
    'حساب وسيط للتحويلات بين الصناديق والبنوك',
    ARRAY['asset']::text[],
    true,  -- posting_required
    false, -- allow_shared_account (حصري)
    false, -- is_core_required (اختياري)
    100,   -- sort_order
    now()
)
ON CONFLICT (role_key) DO NOTHING;

-- 2. Add suggested codes for this role
INSERT INTO public.account_role_suggested_codes (role_key, code_pattern, priority, description) VALUES
('CASH_IN_TRANSIT', '1119', 10, 'تحويلات نقدية في الطريق'),
('CASH_IN_TRANSIT', '1118', 20, 'تحويلات بنكية في الطريق')
ON CONFLICT (role_key, code_pattern) DO NOTHING;

COMMIT;


-- Migration 010: Add Cash Variance and Cheque Roles
BEGIN;

-- 1. إضافة الأدوار الجديدة
INSERT INTO public.account_roles (role_key, category, name_ar, description, allowed_account_types, posting_required, allow_shared_account, is_core_required, sort_order)
VALUES
  ('CASH_SHORTAGE_EXPENSE', 'expense', 'عجز الصناديق النقدية', 'حساب لعجز الجرد النقدي', ARRAY['expense']::text[], true, false, false, 200),
  ('CASH_OVERAGE_INCOME', 'revenue', 'زيادة الصناديق النقدية', 'حساب لزيادة الجرد النقدي', ARRAY['revenue', 'income']::text[], true, false, false, 201),
  ('CHEQUES_IN_TRANSIT', 'asset', 'شيكات واردة برسم التحصيل', 'حساب وسيط للشيكات الواردة', ARRAY['asset']::text[], true, false, false, 202),
  ('CHEQUES_PAYABLE', 'liability', 'أوراق دفع - شيكات صادرة', 'حساب وسيط للشيكات الصادرة', ARRAY['liability']::text[], true, false, false, 203)
ON CONFLICT (role_key) DO NOTHING;

-- 2. إضافة المرشحين المعتمدين
INSERT INTO public.account_role_suggested_codes (role_key, code_pattern, priority, description)
VALUES
  ('CASH_SHORTAGE_EXPENSE', '5189', 10, 'عجز الصناديق النقدية'),
  ('CASH_OVERAGE_INCOME', '4189', 10, 'زيادة الصناديق النقدية'),
  ('CHEQUES_IN_TRANSIT', '1118', 10, 'شيكات واردة برسم التحصيل'),
  ('CHEQUES_PAYABLE', '2118', 10, 'أوراق دفع - شيكات صادرة')
ON CONFLICT (role_key, code_pattern) DO NOTHING;

COMMIT;