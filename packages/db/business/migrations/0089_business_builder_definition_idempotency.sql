-- 0089 · target: business · kind: DDL — expand
-- business.menu_definitions/dashboard_definitions/theme_definitions
-- idempotency — config-engine §10.1 carries `Idempotency-Key` on every
-- composite-definition mint. The menu/dashboard mint payload is key-only;
-- theme creation carries scheme/mode/tokens, so the stored fingerprint is
-- the normalized full create payload for every kind (the uniform shape
-- keeps replay honest when a mint carries content). Revision mints bind
-- their fingerprint to {op:'revise', sourceDefinitionId}. Additive nullable
-- columns plus tenant-scoped partial uniques — the 0087 form precedent.
ALTER TABLE business.menu_definitions
  ADD COLUMN idempotency_key text,
  ADD COLUMN idempotency_fingerprint text;

ALTER TABLE business.dashboard_definitions
  ADD COLUMN idempotency_key text,
  ADD COLUMN idempotency_fingerprint text;

ALTER TABLE business.theme_definitions
  ADD COLUMN idempotency_key text,
  ADD COLUMN idempotency_fingerprint text;

CREATE UNIQUE INDEX menu_definitions_tenant_idempotency_key
  ON business.menu_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX dashboard_definitions_tenant_idempotency_key
  ON business.dashboard_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX theme_definitions_tenant_idempotency_key
  ON business.theme_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
