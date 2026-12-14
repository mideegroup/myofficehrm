-- 0015 · target: catalog · kind: DDL — expand
-- catalog.provisioning_jobs — spec 03 §2 ProvisioningJob: coordinates the
-- tenant row, scoped seed (system principal, RBAC, security policy, the
-- INVITED admin principal — never an Account), entitlement snapshot and
-- welcome flow — retry/resume state for the steps that live OUTSIDE the
-- provisioning transaction (spec 14 §2). Never CREATE DATABASE. The
-- membership index row appears at invite acceptance (adr/0008) — there
-- is no catalog identity step.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- catalog.provisioning_jobs: "one row per (tenant_id, step)" — spec 03 §2's
-- "one step record per tenant" made structural. The P1-T5 provisioner's
-- step claim is an UPDATE ... WHERE (tenant_id, step) compare-and-set:
-- without uniqueness a racing pair could each hold a row for the same
-- step and double-execute side effects; the constraint also makes the
-- ensure-ledger upsert (ON CONFLICT DO NOTHING) possible. Expand-only:
-- N-1 code wrote at most one row per step and never depended on the
-- non-unique index's name, so old code runs against the new constraint.

CREATE TABLE catalog.provisioning_jobs (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid        NOT NULL
             REFERENCES catalog.tenants (id),
  step       text        NOT NULL
             CHECK (step IN ('insertTenant', 'seed', 'entitlement',
                             'welcome', 'activate')),
  status     text        NOT NULL
             CHECK (status IN ('pending', 'running', 'done', 'failed')),
  error      text,
  attempts   integer     NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX provisioning_jobs_tenant_step_key
  ON catalog.provisioning_jobs (tenant_id, step);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.provisioning_jobs TO app_runtime;
