

CREATE TABLE company_provisioning_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id UUID NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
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

CREATE UNIQUE INDEX uq_initial_bootstrap_per_company
  ON company_provisioning_jobs (company_id, job_type)
  WHERE job_type = 'initial_bootstrap';

CREATE INDEX idx_jobs_pending_ready
  ON company_provisioning_jobs (next_retry_at)
  WHERE status = 'pending';

CREATE INDEX idx_jobs_processing_stale
  ON company_provisioning_jobs (locked_at)
  WHERE status = 'processing';


  CREATE TABLE company_provisioning_steps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id UUID NOT NULL REFERENCES company_provisioning_jobs(id) ON DELETE CASCADE,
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

CREATE INDEX idx_steps_job_pending ON company_provisioning_steps (job_id, step_order)
  WHERE status IN ('pending','failed');

  