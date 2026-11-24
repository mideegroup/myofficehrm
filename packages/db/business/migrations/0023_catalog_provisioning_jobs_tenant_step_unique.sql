-- 0023 · target: catalog · kind: DDL — expand (new UNIQUE index)
-- catalog.provisioning_jobs: "one row per (tenant_id, step)" — spec 03 §2's
-- "one step record per tenant" made structural. The P1-T5 provisioner's
-- step claim is an UPDATE ... WHERE (tenant_id, step) compare-and-set:
-- without uniqueness a racing pair could each hold a row for the same
-- step and double-execute side effects; the constraint also makes the
-- ensure-ledger upsert (ON CONFLICT DO NOTHING) possible. Expand-only:
-- N-1 code wrote at most one row per step and never depended on the
-- non-unique index's name, so old code runs against the new constraint.
CREATE UNIQUE INDEX provisioning_jobs_tenant_step_key
  ON catalog.provisioning_jobs (tenant_id, step);

DROP INDEX catalog.provisioning_jobs_tenant_step_idx;
