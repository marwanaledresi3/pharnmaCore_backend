-- ═══════════════════════════════════════════════════════════════════════════
-- Migration: جداول متابعة تهيئة الشركة
-- التاريخ: 2025-11-30
-- ═══════════════════════════════════════════════════════════════════════════

-- ─────────────────────────────────────────────────────────────────────────
-- 1) جدول المهام
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.company_provisioning_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES public.companies(id) ON DELETE CASCADE,
  job_type VARCHAR(50) NOT NULL DEFAULT 'initial_bootstrap',
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  last_error TEXT,
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_at TIMESTAMPTZ,
  locked_by TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_jobs_status CHECK (status IN ('pending','processing','completed','failed'))
);

-- يمنع مهمتين initial_bootstrap لنفس الشركة
CREATE UNIQUE INDEX IF NOT EXISTS uq_initial_bootstrap_per_company
  ON public.company_provisioning_jobs (company_id, job_type)
  WHERE job_type = 'initial_bootstrap';

-- لسحب المهام الجاهزة بسرعة
CREATE INDEX IF NOT EXISTS idx_jobs_pending_ready
  ON public.company_provisioning_jobs (next_retry_at)
  WHERE status = 'pending';

-- للـ Watchdog (كشف المهام المعلقة)
CREATE INDEX IF NOT EXISTS idx_jobs_processing_stale
  ON public.company_provisioning_jobs (locked_at)
  WHERE status = 'processing';

-- ─────────────────────────────────────────────────────────────────────────
-- 2) جدول الخطوات
-- ─────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.company_provisioning_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES public.company_provisioning_jobs(id) ON DELETE CASCADE,
  step_key VARCHAR(50) NOT NULL,
  step_order INT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending',
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_steps_status CHECK (status IN ('pending','processing','completed','failed')),
  CONSTRAINT uq_job_step UNIQUE (job_id, step_key)
);

CREATE INDEX IF NOT EXISTS idx_steps_job_pending
  ON public.company_provisioning_steps (job_id, step_order)
  WHERE status IN ('pending','failed');

-- ─────────────────────────────────────────────────────────────────────────
-- 3) Trigger لتحديث updated_at في jobs
-- ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fn_provisioning_jobs_set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_provisioning_jobs_updated_at ON public.company_provisioning_jobs;
CREATE TRIGGER trg_provisioning_jobs_updated_at
  BEFORE UPDATE ON public.company_provisioning_jobs
  FOR EACH ROW EXECUTE FUNCTION public.fn_provisioning_jobs_set_updated_at();