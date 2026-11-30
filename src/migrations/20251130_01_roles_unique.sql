-- ═══════════════════════════════════════════════════════════════════════════
-- Migration: إضافة unique constraint على (company_id, name) في roles
-- التاريخ: 2025-11-30
-- السبب: Role.findOrCreate تحتاج هذا القيد لضمان idempotency
-- ═══════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
  -- 1) تحقق إذا القيد موجود أصلاً
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'uq_roles_company_name'
      AND conrelid = 'public.roles'::regclass
  ) THEN
    RAISE NOTICE 'Constraint uq_roles_company_name already exists — skipping';
    RETURN;
  END IF;

  -- 2) تحقق من عدم وجود تكرارات
  IF EXISTS (
    SELECT 1 FROM public.roles
    GROUP BY company_id, name
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION
      'Cannot add unique constraint: duplicate (company_id, name) rows exist in public.roles. '
      'Clean up duplicates first, then re-run this migration.';
  END IF;

  -- 3) أضف القيد
  ALTER TABLE public.roles
    ADD CONSTRAINT uq_roles_company_name UNIQUE (company_id, name);

  RAISE NOTICE 'Constraint uq_roles_company_name added successfully';
END $$;