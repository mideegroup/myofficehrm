-- 0061 · target: business · kind: DDL — expand + RLS posture
-- business.leave_adjustments — spec modules/leave §6.1
-- LeaveAdjustment (P3-T1): the correction ledger — manual
-- adjustments + the carryover-expiry sweep's `−expired` rows (§4.5).
-- APPEND-ONLY: `SELECT, INSERT` exactly — same posture as
-- leave_entitlements (a correction is a NEW row, never an edit;
-- UPDATE/DELETE are the history-rewrite vectors). No `updated_at`.
--
-- `amount` is signed non-zero (the CHECK — a zero adjustment is a
-- no-op that must never post). `reason` is required free text —
-- vocabulary convention `manual | correction | carryover-expiry`
-- recorded by the writers (§6.1 — free text recorded, convention
-- documented; not a DB enum). `actor_id` = the posting user, NULL
-- for system sweeps (value ref → users — the lifecycle_events
-- convention). `period` is the leave-year's start business-date —
-- the balance row the adjustment lands on (§6.2's Σ source for
-- `adjusted`).
-- FK postures (§14): employee → composite CASCADE; leave_type →
-- RESTRICT.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.leave_entitlements.idempotency_key +
-- business.leave_adjustments.idempotency_key — leave.md §10.1's
-- conventions row honors `Idempotency-Key` on the admin surface
-- (`02` §10); the ledger POSTs mint rows whose double-submit would
-- double-post against the materialized balance. Same employee_documents/F-LEAVE-3
-- precedent as leave_requests: the replay resolves to the FIRST mint,
-- a foreign-key reuse 409s. Additive nullable columns; only
-- key-bearing posts compete, so a partial unique index is the dedupe
-- primitive (no key → no constraint, pre-key rows never violate).
-- Tenant-prefixed like every shared-schema unique (one tenant's key
-- never collides with another's).

CREATE TABLE business.leave_adjustments (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id   uuid NOT NULL,
  leave_type_id uuid NOT NULL,
  period        date NOT NULL,
  amount        numeric(10,2) NOT NULL,
  reason        text NOT NULL,
  -- value ref → users; NULL = system sweep
  actor_id      uuid,
  idempotency_key text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (amount <> 0),
  CHECK (btrim(reason) <> ''),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, leave_type_id)
      REFERENCES business.leave_types (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_adjustments_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_adjustments_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_adjustments_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_adjustments_actor_id_actor_fkey
    FOREIGN KEY (tenant_id, actor_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX leave_adjustments_tenant_employee_idx
  ON business.leave_adjustments (tenant_id, employee_id);
CREATE INDEX leave_adjustments_tenant_type_period_idx
  ON business.leave_adjustments (tenant_id, leave_type_id, period);

CREATE UNIQUE INDEX leave_adjustments_tenant_idempotency_key
  ON business.leave_adjustments (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.leave_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.leave_adjustments FORCE ROW LEVEL SECURITY;

CREATE POLICY leave_adjustments_tenant_isolation ON business.leave_adjustments
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Append-only (§14): SELECT, INSERT exactly — the grant, the manifest
-- mode, and the policy-coverage.json grantExceptions row all say the
-- same thing.
GRANT SELECT, INSERT ON business.leave_adjustments TO app_runtime;
REVOKE UPDATE, DELETE ON business.leave_adjustments FROM app_runtime;
