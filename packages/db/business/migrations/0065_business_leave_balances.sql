-- 0065 · target: business · kind: DDL — expand + RLS posture
-- business.leave_balances — spec modules/leave §6.1/§6.2
-- LeaveBalance (P3-T1): the MATERIALIZED read model — one row per
-- (tenant_id, employee_id, leave_type_id, period) (the unique),
-- created lazily by the first touching write (entitlement,
-- adjustment, or request submit — insert-or-read on the unique,
-- race → re-read per §6.3).
--
-- Columns move ONLY through the §6.3 write discipline —
-- `SELECT … FOR UPDATE` inside the write tx, every mutation
-- re-asserting its column's Σ-source (entitled ← Σ entitlements,
-- adjusted ← Σ adjustments, taken ← Σ approved requests, pending ←
-- Σ submitted requests — §6.2). The row is a PROJECTION, never an
-- input; `available = entitled + adjusted − taken − pending` is
-- derived per §6.2 — NEVER stored.
--
-- FK postures (§14): employee → composite CASCADE (valueless-without-
-- parent child); leave_type → RESTRICT (shared config is never
-- disposable — a type's balances keep reading after archive).
CREATE TABLE business.leave_balances (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id   uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  period        date NOT NULL,
  entitled      numeric(10,2) NOT NULL DEFAULT 0,
  taken         numeric(10,2) NOT NULL DEFAULT 0,
  pending       numeric(10,2) NOT NULL DEFAULT 0,
  adjusted      numeric(10,2) NOT NULL DEFAULT 0,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employee_id, leave_type_id, period),
  CHECK (entitled >= 0),
  CHECK (taken >= 0),
  CHECK (pending >= 0),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, leave_type_id)
      REFERENCES business.leave_types (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_balances_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_balances_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_balances_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.leave_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.leave_balances FORCE ROW LEVEL SECURITY;

CREATE POLICY leave_balances_tenant_isolation ON business.leave_balances
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §14: materialized-column movement + lazy row open only — DELETE is
-- never a runtime path.
GRANT SELECT, INSERT, UPDATE ON business.leave_balances TO app_runtime;
REVOKE DELETE ON business.leave_balances FROM app_runtime;
