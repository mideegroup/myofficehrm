-- 0064 · target: business · kind: DDL — expand + RLS posture
-- business.leave_entitlements — spec modules/leave §6.1
-- LeaveEntitlement (P3-T1): the POSTED GRANT ledger — accrual slices
-- (§4.2 delta-posting), front-loads (perPeriod), carry-ins (§4.4),
-- manual admin grants. APPEND-ONLY: `SELECT, INSERT` exactly — the
-- compensation_records/`LifecycleEvent` precedent (a wrong posting is
-- corrected by a LeaveAdjustment, never edited; UPDATE/DELETE are the
-- history-rewrite vectors). No `updated_at` — the row never moves
-- under a runtime grant; the §10 visibility markers (created_by/
-- deleted_at/purged_at) are owner-tier writes.
--
-- `period` is the leave-year's start business-date (§4.1 — the
-- `leave.yearStart` TenantSetting MM-DD, default '01-01').
-- `source_policy_id` names the authoring policy — NULL for manual
-- posts (§6.1 recorded); RESTRICT per §14 (a policy is never
-- hard-deleted under posted rows — shared config is never
-- disposable). `carried_over` marks the carry-in component of
-- `amount` (NULL = not carry — the §4.5 expiry sweep's Σ source; the
-- CHECK binds 0 ≤ carried_over ≤ amount). `amount > 0` — a grant is
-- positive; negative corrections belong to leave_adjustments.
-- `employee_id` → composite CASCADE (§14 — valueless-without-parent
-- child; erasure + employee hard-delete take the ledger with the row).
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

CREATE TABLE business.leave_entitlements (
  tenant_id        uuid NOT NULL,
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id      uuid NOT NULL,
  leave_type_id    uuid NOT NULL,
  period           date NOT NULL,
  amount           numeric(10,2) NOT NULL,
  carried_over     numeric(10,2),
  source_policy_id uuid,
  idempotency_key  text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at        timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (amount > 0),
  CHECK (carried_over IS NULL OR (carried_over >= 0 AND
                                    carried_over <= amount)),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, leave_type_id)
      REFERENCES business.leave_types (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, source_policy_id)
      REFERENCES business.leave_policies (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_entitlements_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_entitlements_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_entitlements_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX leave_entitlements_tenant_employee_idx
  ON business.leave_entitlements (tenant_id, employee_id);
CREATE INDEX leave_entitlements_tenant_type_period_idx
  ON business.leave_entitlements (tenant_id, leave_type_id, period);

CREATE UNIQUE INDEX leave_entitlements_tenant_idempotency_key
  ON business.leave_entitlements (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.leave_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.leave_entitlements FORCE ROW LEVEL SECURITY;

CREATE POLICY leave_entitlements_tenant_isolation ON business.leave_entitlements
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Append-only (§14): SELECT, INSERT exactly — the grant, the manifest
-- mode, and the policy-coverage.json grantExceptions row all say the
-- same thing.
GRANT SELECT, INSERT ON business.leave_entitlements TO app_runtime;
REVOKE UPDATE, DELETE ON business.leave_entitlements FROM app_runtime;
