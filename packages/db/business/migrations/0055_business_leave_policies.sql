-- 0055 · target: business · kind: DDL — expand + RLS posture
-- business.leave_policies — spec modules/leave §3 LeavePolicy (P3-T1):
-- accrual + eligibility rules, effective-dated per §3.1 (the
-- compensation_records versioning precedent). Recorded rules:
--   • `[effective_from, effective_to)` windows for one `leave_type_id`
--     MUST NOT overlap; at most one open-ended row (`effective_to IS
--     NULL`) = THE current policy. Non-overlap is APP-enforced under a
--     per-type advisory lock (§14 — the delegation/compensation
--     precedent; no clean exclusion constraint exists).
--   • criteria/rate fields on a LIVE window are IMMUTABLE — a change
--     is a new version that closes the live predecessor's
--     `effective_to` in the same transaction (the §3.1 succession
--     seam). Fields on a FUTURE window may still edit.
-- Grant posture (§14): SELECT, INSERT + UPDATE(effective_to, rowversion) —
-- the narrow column grant is exactly the window-close write plus its
-- mandatory optimistic-concurrency token companion (the
-- lifecycle_events.applied_at / compensation_records.effective_to
-- precedent). UPDATE/DELETE are the history-rewrite vectors
-- the runtime role never holds on an effective-dated table.
--
-- `accrual_rate` stays NULL-able: a `none` policy legitimately has no
-- per-tick amount (entitlements post manually — the UNPAID posture);
-- the CHECK binds it for the accruing frequencies. `accrualFrequency`
-- ∈ none | monthly | yearly | perPeriod (§3.2); `prorationRule`
-- ∈ none | daily | completed-months (§3.4 — point-grant proration
-- basis; `monthly` accrual's cadence IS its proration).
-- `carryover_cap` NULL = ZERO carryover (§3.4 — explicit, not
-- "unlimited"; the safe default); NULL `carryover_expiry_months` =
-- the carry doesn't expire inside the period (it still re-caps at the
-- next rollover). `eligibility` JSONB carries §3.3's three named
-- criteria (legalEntityIds/minTenureDays/employmentTypes) — all keys
-- optional, absent/empty object = everyone eligible.
-- `leave_type_id` RESTRICTs per §14 — shared config is never
-- disposable; type hard-delete gates on zero references (§10).
-- A history entity: no `active` — the effective window IS its domain
-- state (§14).
CREATE TABLE business.leave_policies (
  tenant_id               uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  leave_type_id           uuid NOT NULL,
  name                    text NOT NULL,
  accrual_rate            numeric(10,2),
  accrual_frequency       text NOT NULL DEFAULT 'none',
  proration_rule          text NOT NULL DEFAULT 'none',
  carryover_cap           numeric(10,2),
  carryover_expiry_months integer,
  eligibility             jsonb,
  effective_from          date NOT NULL,
  effective_to            date,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at               timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (accrual_frequency IN ('none', 'monthly', 'yearly', 'perPeriod')),
  CHECK (proration_rule IN ('none', 'daily', 'completed-months')),
  -- §3.1: the rate ↔ frequency biconditional — a `none` policy carries
    -- NO rate (a stray rate would be dead config nobody reads); an
    -- accruing frequency requires one.
    CHECK ((accrual_frequency = 'none') = (accrual_rate IS NULL)),
  CHECK (carryover_expiry_months IS NULL OR carryover_expiry_months > 0),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  FOREIGN KEY (tenant_id, leave_type_id)
      REFERENCES business.leave_types (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_policies_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_policies_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_policies_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX leave_policies_tenant_type_idx
  ON business.leave_policies (tenant_id, leave_type_id);

ALTER TABLE business.leave_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.leave_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY leave_policies_tenant_isolation ON business.leave_policies
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §14's recorded posture: SELECT, INSERT + the narrow window-close
-- column grant (attacl — invisible to the relacl coverage/drift
-- posture, same as the lifecycle_events.applied_at seam; the grantExceptions
-- baseline in policy-coverage.json records it).
GRANT SELECT, INSERT ON business.leave_policies TO app_runtime;
REVOKE UPDATE, DELETE ON business.leave_policies FROM app_runtime;
GRANT UPDATE (effective_to, rowversion, updated_by, updated_at) ON business.leave_policies TO app_runtime;
