-- 0051 · target: business · kind: DDL — expand + RLS posture
-- business.compensation_records — spec 03 §5 CompensationRecord +
-- employee-core §2.3 (P2-T10): the effective-dated compensation log.
-- §2.3's recorded rules:
--   • windows for one employee MUST NOT overlap — [effective_from,
--     effective_to) half-open (the employments convention), NULL
--     effective_to = open-ended = THE current row (at most one live).
--   • append-only — corrections are NEW rows naming the superseded row
--     (supersedes_id), never edits: the AuditLog stance. Grant =
--     SELECT, INSERT (policy-coverage.json grantExceptions) plus the
--     narrow column grant — UPDATE (effective_to, rowversion) — the
--     recorded seam plus its mandatory optimistic-concurrency token
--     companion. A succession write uses it to close the open-ended
--     predecessor in the same tx (the lifecycle_events.applied_at precedent).
--     A correction never closes anything — it voids its target.
--   • reason ∈ hire | review | promotion | correction; the CHECK binds
--     correction ⟺ supersedes_id IS NOT NULL.
-- `actor_id` is a VALUE ref → users (the lifecycle_events convention —
-- a hard-deleted user must not rip the history it recorded).
-- `employee_id` is CASCADE — §10's valueless-child precedent: the
-- record's PII dies with the parent (payroll-grade data).
-- `supersedes_id` self-references ON DELETE NO ACTION — the employee
-- cascade deletes every row in one statement, and the check evaluates
-- at statement end; a lone row delete (never exposed) refuses while a
-- correction still names it.
CREATE TABLE business.compensation_records (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id    uuid NOT NULL,
  effective_from date NOT NULL,
  effective_to   date,
  amount_minor   bigint NOT NULL,
  currency_code  char(3) NOT NULL,
  pay_frequency  text NOT NULL,
  reason         text NOT NULL,
  supersedes_id  uuid,
  -- value ref → users
  actor_id       uuid,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (pay_frequency IN ('hourly', 'monthly', 'annual')),
  CHECK (reason IN ('hire', 'review', 'promotion', 'correction')),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  CHECK ((reason = 'correction') = (supersedes_id IS NOT NULL)),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, supersedes_id)
      REFERENCES business.compensation_records (tenant_id, id)
      ON DELETE NO ACTION,
  CONSTRAINT compensation_records_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT compensation_records_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT compensation_records_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT compensation_records_actor_id_actor_fkey
    FOREIGN KEY (tenant_id, actor_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX compensation_records_tenant_employee_idx
  ON business.compensation_records (tenant_id, employee_id);
-- The "current compensation" lookup + the single-open-window check.
CREATE INDEX compensation_records_open_idx
  ON business.compensation_records (tenant_id, employee_id)
  WHERE effective_to IS NULL;

ALTER TABLE business.compensation_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.compensation_records FORCE ROW LEVEL SECURITY;

CREATE POLICY compensation_records_tenant_isolation ON business.compensation_records
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Append-only: SELECT, INSERT + the narrow window-close column grant
-- (attacl — invisible to the relacl coverage/drift posture, same as
-- the lifecycle_events.applied_at seam; the grantExceptions reason records it).
GRANT SELECT, INSERT ON business.compensation_records TO app_runtime;
REVOKE UPDATE, DELETE ON business.compensation_records FROM app_runtime;
GRANT UPDATE (effective_to, rowversion, updated_by, updated_at) ON business.compensation_records TO app_runtime;
