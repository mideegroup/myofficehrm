-- 0047 · target: business · kind: DDL — expand + RLS posture
-- business.delegations — employee-core §6 Delegation (P2-T8): acting-
-- approver COVERAGE — `delegator → delegate` within `scope`
-- (leaveApprovals|attendanceApprovals|all) and the INCLUSIVE window
-- `[from_date, to_date]`. This is NOT a permission grant (`03` §9's
-- recorded design defect to avoid): coverage resolution is a lookup —
-- `revoked_at IS NULL AND today ∈ [from_date, to_date]` — consumed by
-- approver resolution; the delegate's own actor identity still stamps
-- every audited action. `actor_id` records who filed the row (the
-- delegator self-service, or an admin acting for them). Overlap is
-- app-enforced under a per-(delegator,scope) advisory lock — `03` §9
-- records that a clean exclusion constraint needs an extension and
-- was not demanded. Both employee FKs CASCADE — a deleted employee's
-- coverage rows die with them (valueless without the parent; no §10
-- visibility columns).
CREATE TABLE business.delegations (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  delegator_id uuid NOT NULL,
  delegate_id  uuid NOT NULL,
  scope        text NOT NULL,
  from_date    date NOT NULL,
  to_date      date NOT NULL,
  actor_id     uuid NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  revoked_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (scope IN ('leaveApprovals', 'attendanceApprovals', 'all')),
  CHECK (to_date >= from_date),
  FOREIGN KEY (tenant_id, delegator_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, delegate_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT delegations_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT delegations_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT delegations_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT delegations_actor_id_actor_fkey
    FOREIGN KEY (tenant_id, actor_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX delegations_tenant_delegator_idx
  ON business.delegations (tenant_id, delegator_id);
CREATE INDEX delegations_tenant_delegate_idx
  ON business.delegations (tenant_id, delegate_id);

ALTER TABLE business.delegations ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.delegations FORCE ROW LEVEL SECURITY;

CREATE POLICY delegations_tenant_isolation ON business.delegations
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.delegations TO app_runtime;
