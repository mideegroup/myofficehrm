-- 0072 · target: business · kind: DDL — expand
-- business.leave_entitlements.idempotency_key +
-- business.leave_adjustments.idempotency_key — leave.md §10.1's
-- conventions row honors `Idempotency-Key` on the admin surface
-- (`02` §10); the ledger POSTs mint rows whose double-submit would
-- double-post against the materialized balance. Same 0059/F-LEAVE-3
-- precedent as leave_requests: the replay resolves to the FIRST mint,
-- a foreign-key reuse 409s. Additive nullable columns; only
-- key-bearing posts compete, so a partial unique index is the dedupe
-- primitive (no key → no constraint, pre-key rows never violate).
-- Tenant-prefixed like every shared-schema unique (one tenant's key
-- never collides with another's).
ALTER TABLE business.leave_entitlements
  ADD COLUMN idempotency_key text;

CREATE UNIQUE INDEX leave_entitlements_tenant_idempotency_key
  ON business.leave_entitlements (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.leave_adjustments
  ADD COLUMN idempotency_key text;

CREATE UNIQUE INDEX leave_adjustments_tenant_idempotency_key
  ON business.leave_adjustments (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
