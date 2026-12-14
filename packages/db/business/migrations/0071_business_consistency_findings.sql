-- 0071 · target: business · kind: DDL — expand + RLS posture
-- business.consistency_findings — leave.md §6.4 + employee-core §11's
-- queryable findings surface (P3-T6's S3 item): the consistency.check
-- consumer's findings must be admin-visible beyond
-- scheduled_jobs.last_error, so each failed assertion lands here
-- keyed by `fingerprint` — a deterministic kind+subjects digest the
-- writer owns. Re-runs REFRESH the same row (detail + last_seen_at
-- update, resolved_at clears via ON CONFLICT) instead of
-- duplicating; the end-of-scan sweep resolves every open finding the
-- fresh run no longer reproduces — "fixed" is derived from absence,
-- never asserted by the sweep that fixed it (the sweeps-fix /
-- checker-reports split — this table is the checker's journal).
-- `severity` partitions §11's warning-grade (hoursPerWeek ≈
-- Σ weeklyPattern) from drift-grade — warnings surface without
-- throwing the job. No deleted_at: an open resolved_at IS NULL is
-- the live set; resolved rows stay for the audit trail.
-- `subject_employee_id` is the erasure hook: a VALUE ref (no FK —
-- the workflow subjectId precedent) naming the employee the finding
-- is about, so subject erasure deletes their findings through the
-- manifest's column rule instead of leaking detail payloads past
-- the subject's own rows. NULL on org-level findings.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- P4-T10 (config-engine §14): the consistency lane gains the spec's error
-- grade for integrity classes S1/S3/S7. The change EXPANDS admitted shapes
-- — no stored row is rewritten and no previously valid row becomes invalid.

CREATE TABLE business.consistency_findings (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  kind                text NOT NULL,
  severity            text NOT NULL,
  fingerprint         text NOT NULL,
  detail              jsonb NOT NULL,
  subject_employee_id uuid,
  first_seen_at       timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  resolved_at         timestamptz,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, fingerprint),
  CHECK (severity IN ('drift', 'warning', 'error')),
  CONSTRAINT consistency_findings_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT consistency_findings_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT consistency_findings_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- The admin list's open/resolved partition — the read surface's
-- primary filter (findings status, not an id range).
CREATE INDEX consistency_findings_tenant_status_idx
  ON business.consistency_findings (tenant_id, resolved_at);

-- The subject-erasure walk's filter (erasure-manifest's column rule).
CREATE INDEX consistency_findings_tenant_subject_idx
  ON business.consistency_findings (tenant_id, subject_employee_id);

ALTER TABLE business.consistency_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.consistency_findings FORCE ROW LEVEL SECURITY;

CREATE POLICY consistency_findings_tenant_isolation
  ON business.consistency_findings
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- The checker's journal: INSERT lands the finding, UPDATE refreshes/
-- resolves it; DELETE is never a runtime path (the leave_requests
-- precedent — resolved rows are the audit trail).
GRANT SELECT, INSERT, UPDATE ON business.consistency_findings TO app_runtime;
REVOKE DELETE ON business.consistency_findings FROM app_runtime;
