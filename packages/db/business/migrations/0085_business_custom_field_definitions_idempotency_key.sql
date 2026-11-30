-- 0085 · target: business · kind: DDL — expand
-- business.custom_field_definitions.idempotency_key — config-engine
-- §10.1 carries `Idempotency-Key` on field-definition creates (the
-- `13` §5 replay posture): a double-submit resolves to the FIRST mint,
-- a foreign-key reuse 409s `STUDIO_IDEMPOTENCY_CONFLICT`. Additive
-- nullable column; only key-bearing posts compete, so a partial unique
-- index is the dedupe primitive. Tenant-prefixed like every shared-schema
-- unique (one tenant's key never collides with another's).
ALTER TABLE business.custom_field_definitions
  ADD COLUMN idempotency_key text;

CREATE UNIQUE INDEX custom_field_definitions_tenant_idempotency_key
  ON business.custom_field_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
