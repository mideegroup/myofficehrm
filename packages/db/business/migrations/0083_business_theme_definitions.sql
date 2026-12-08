-- 0083 · target: business · kind: DDL — expand + RLS posture
-- business.theme_definitions — config-engine §2.6 + §7: a NAMED theme
-- def, not a target-bound singleton. A tenant may hold a library of
-- published themes; `studio.activeTheme` selects one. §15 therefore gives
-- this kind NO (tenant_id,key)-published partial unique — publishing a
-- theme never supersedes a sibling named def. `scheme` is a SCHEME_NAMES
-- member (code registry); `mode_default` is the closed light|dark|system
-- selection. Token overrides land in theme_tokens.
CREATE TABLE business.theme_definitions (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  key            text NOT NULL,
  version        integer NOT NULL,
  status         text NOT NULL DEFAULT 'draft',
  schema_version integer NOT NULL,
  scheme         text NOT NULL,
  mode_default   text NOT NULL,
  published_at   timestamptz,
  published_by   uuid, -- value ref → users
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
  CHECK (schema_version > 0),
  CHECK (mode_default IN ('light', 'dark', 'system'))
);

-- §7.1: at most ONE open draft per logical def — live-only predicate:
-- archive/purge stamps leave status='draft' and must not hold the slot.
-- Named published themes deliberately carry no singleton-publish index (§15).
CREATE UNIQUE INDEX theme_definitions_one_draft_per_key
  ON business.theme_definitions (tenant_id, key)
  WHERE status = 'draft' AND deleted_at IS NULL AND purged_at IS NULL;

ALTER TABLE business.theme_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.theme_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY theme_definitions_tenant_isolation
  ON business.theme_definitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.theme_definitions TO app_runtime;
