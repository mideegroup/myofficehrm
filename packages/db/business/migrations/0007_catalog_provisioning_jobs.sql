-- 0007 · target: catalog · kind: DDL — expand
-- catalog.provisioning_jobs — spec 03 §2 ProvisioningJob: coordinates the
-- tenant row, scoped seed, IdentityStub, entitlement snapshot and welcome
-- flow — retry/resume state for the steps that live OUTSIDE the
-- provisioning transaction (spec 14 §2). Never CREATE DATABASE.
CREATE TABLE catalog.provisioning_jobs (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid        NOT NULL
             REFERENCES catalog.tenants (id),
  step       text        NOT NULL
             CHECK (step IN ('insertTenant', 'seed', 'registerStub',
                             'entitlement', 'welcome', 'activate')),
  status     text        NOT NULL
             CHECK (status IN ('pending', 'running', 'done', 'failed')),
  error      text,
  attempts   integer     NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX provisioning_jobs_tenant_step_idx
  ON catalog.provisioning_jobs (tenant_id, step);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.provisioning_jobs TO app_runtime;
