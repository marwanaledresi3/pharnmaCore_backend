-- migrations/20251130_03_provisioning_jobs_options.sql

ALTER TABLE public.company_provisioning_jobs
  ADD COLUMN IF NOT EXISTS options JSONB NOT NULL DEFAULT '{}'::jsonb;

COMMENT ON COLUMN public.company_provisioning_jobs.options IS
  'خيارات التهيئة (createdBy, defaultCurrencyId, industryId, industryCode, industryIds) — تُمرَّر لكل خطوة';


  -- يجب أن يعيد صفاً
SELECT conname FROM pg_constraint WHERE conname = 'uq_roles_company_name';

-- يجب أن يعيد الجدولين
SELECT tablename FROM pg_tables
WHERE tablename IN ('company_provisioning_jobs', 'company_provisioning_steps');

-- يجب أن يعيد 2 فهرس
SELECT indexname FROM pg_indexes
WHERE tablename = 'company_provisioning_jobs';

SELECT column_name FROM information_schema.columns
WHERE table_name = 'company_provisioning_jobs' AND column_name = 'options';
-- يجب أن يعيد صفاً واحداً

-- ALTER TABLE public.company_provisioning_jobs
--   ADD COLUMN IF NOT EXISTS options JSONB NOT NULL DEFAULT '{}'::jsonb;