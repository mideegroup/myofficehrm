-- 0087 · target: business · kind: DDL — expand
-- business.form_definitions idempotency — config-engine §10.1 carries
-- `Idempotency-Key` on composite-definition mints with the same replay
-- posture as custom fields: a retry resolves to the FIRST version-one draft,
-- while reuse with a different payload 409s `STUDIO_IDEMPOTENCY_CONFLICT`.
-- The fingerprint stores the original normalized payload so post-create
-- lifecycle transitions cannot change which retry is a replay. Additive
-- nullable columns plus a tenant-scoped partial unique.
ALTER TABLE business.form_definitions
  ADD COLUMN idempotency_key text,
  ADD COLUMN idempotency_fingerprint text;

CREATE UNIQUE INDEX form_definitions_tenant_idempotency_key
  ON business.form_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
