-- 0037 · target: business · kind: DDL — expand + RLS posture
-- business.lifecycle_events — spec 03 §5 LifecycleEvent + employee-core
-- §3 (P2-T6): the append-only transition log — "the log is the truth,
-- edits would destroy it" (§3.1). Corrections land as NEW events whose
-- payload.correctsEventId names the superseded row.
--
-- `applied_at` is the §3.3 pending marker: NULL = recorded-pending
-- (future-dated — the state mutation lands on/after effective_date via
-- the P2-T9 ScheduledJob sweep); set at write time once the apply pass
-- ran. It is written ONLY at INSERT under this card — the append-only
-- grant (SELECT, INSERT — policy-coverage.json grantExceptions, the
-- AuditLog stance) keeps app_runtime from a table-level UPDATE; the
-- P2-T9 sweep marks application through the recorded narrow
-- UPDATE(applied_at, rowversion) column grant — the business column
-- plus the mandatory optimistic-concurrency token companion.
--
-- `actor_id` is a VALUE ref → users (nullable — system-originated
-- writes have none, same convention as AuditLog.actorId §8): a
-- hard-deleted user must not rip the history it recorded.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- P2-T9's lifecycle pending-event sweep marks application on
-- `lifecycle_events.applied_at`. The lifecycle_events table comment records this
-- exact decision point: the append-only grant (SELECT, INSERT — the
-- AuditLog stance, policy-coverage.json grantExceptions) keeps
-- app_runtime from a table-level UPDATE, and the sweep either amends
-- with a narrow column grant or tracks application in its own
-- bookkeeping. The recorded seam is the column grant — written here.
--
-- `GRANT UPDATE (applied_at, rowversion)` is a COLUMN-level privilege
-- (attacl, not relacl): the table-level ACL stays SELECT+INSERT, so the
-- append-only posture, the coverage gate, and the drift audit all see
-- the same table-level grant set as before — the exception's reason text stays
-- truthful. Postgres authorizes the applied_at/rowversion write under
-- it while every other column stays unwritable; the RLS tenant policy
-- binds the write scope as always.

CREATE TABLE business.lifecycle_events (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id    uuid NOT NULL,
  type           text NOT NULL,
  effective_date date NOT NULL,
  payload        jsonb,
  reason         text,
  actor_id       uuid, -- value ref → users
  applied_at     timestamptz, -- NULL = pending (§3.3 future-dated)
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (type IN ('hire', 'probation', 'confirmation', 'promotion',
                  'transfer', 'suspension', 'reinstatement',
                  'resignation', 'termination', 'rehire')),
  FOREIGN KEY (tenant_id, employee_id)
    REFERENCES business.employees (tenant_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX lifecycle_events_tenant_employee_idx
  ON business.lifecycle_events (tenant_id, employee_id);
CREATE INDEX lifecycle_events_tenant_pending_idx
  ON business.lifecycle_events (tenant_id, applied_at)
  WHERE applied_at IS NULL;

ALTER TABLE business.lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.lifecycle_events FORCE ROW LEVEL SECURITY;

CREATE POLICY lifecycle_events_tenant_isolation ON business.lifecycle_events
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON business.lifecycle_events TO app_runtime;
REVOKE UPDATE, DELETE ON business.lifecycle_events FROM app_runtime;

GRANT UPDATE (applied_at, rowversion) ON business.lifecycle_events TO app_runtime;
