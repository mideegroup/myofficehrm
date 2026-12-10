-- 0072 · target: business · kind: DDL — expand + RLS posture
-- business.dashboard_definitions — config-engine §2.5 + §7: the
-- versioned dashboard def. `key` is the DASHBOARD_TARGETS member ('home'
-- in Phase 4); publish IS apply, so the singleton-publish partial unique
-- lands here. Version/status/schemaVersion semantics are the shared
-- composite machine (§7).
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.menu_definitions/dashboard_definitions/theme_definitions
-- idempotency — config-engine §10.1 carries `Idempotency-Key` on every
-- composite-definition mint. The menu/dashboard mint payload is key-only;
-- theme creation carries scheme/mode/tokens, so the stored fingerprint is
-- the normalized full create payload for every kind (the uniform shape
-- keeps replay honest when a mint carries content). Revision mints bind
-- their fingerprint to {op:'revise', sourceDefinitionId}. Additive nullable
-- columns plus tenant-scoped partial uniques — the form_definitions precedent.

CREATE TABLE business.dashboard_definitions (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  key            text NOT NULL,
  version        integer NOT NULL,
  status         text NOT NULL DEFAULT 'draft',
  schema_version integer NOT NULL,
  idempotency_key  text,
  idempotency_fingerprint text,
  published_at   timestamptz,
  published_by   uuid, -- value ref → users
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid, -- value ref → users; NULL = system
  deleted_at     timestamptz,
  purged_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key, version),
  CHECK (key ~ '^[a-z][a-z0-9-]{0,63}$'),
  CHECK (version > 0),
  CHECK (status IN ('draft', 'published', 'superseded')),
  CHECK (schema_version > 0)
);

-- §7.1: at most ONE open draft per logical def — live-only predicate:
-- archive/purge stamps leave status='draft' and must not hold the slot.
CREATE UNIQUE INDEX dashboard_definitions_one_draft_per_key
  ON business.dashboard_definitions (tenant_id, key)
  WHERE status = 'draft' AND deleted_at IS NULL AND purged_at IS NULL;

CREATE UNIQUE INDEX dashboard_definitions_one_published_per_key
  ON business.dashboard_definitions (tenant_id, key)
  WHERE status = 'published';

CREATE UNIQUE INDEX dashboard_definitions_tenant_idempotency_key
  ON business.dashboard_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.dashboard_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.dashboard_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY dashboard_definitions_tenant_isolation
  ON business.dashboard_definitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.dashboard_definitions TO app_runtime;
