-- 0079 · target: business · kind: DDL — expand + RLS posture
-- business.menu_definitions — config-engine §2.4 + §7: the versioned
-- tenant layer over the code nav. `key` is the tenant-minted chain slug
-- (internal plumbing only); `name` is the tenant-visible chain label.
-- Publish IS apply across chains, so the singleton-publish partial unique
-- is per tenant. Version/status/schemaVersion semantics are the shared
-- composite machine (§7).
CREATE TABLE business.menu_definitions (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  key            text NOT NULL,
  name           text NOT NULL,
  version        integer NOT NULL,
  status         text NOT NULL DEFAULT 'draft',
  schema_version integer NOT NULL,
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
  CONSTRAINT menu_definitions_name_check
    CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  CHECK (version > 0),
  CHECK (status IN ('draft', 'published', 'superseded')),
  CHECK (schema_version > 0)
);

-- §7.1: at most ONE open draft per logical def — live-only predicate:
-- archive/purge stamps leave status='draft' and must not hold the slot.
CREATE UNIQUE INDEX menu_definitions_one_draft_per_key
  ON business.menu_definitions (tenant_id, key)
  WHERE status = 'draft' AND deleted_at IS NULL AND purged_at IS NULL;

-- §7.1: every extant chain holds a tenant-visible name (uniqueness itself
-- is service-enforced across chain heads — only hard delete frees one),
-- and publish supersedes across chains, so the singleton-publish partial
-- unique is per TENANT rather than per chain key.
CREATE UNIQUE INDEX menu_definitions_one_published_per_tenant
  ON business.menu_definitions (tenant_id)
  WHERE status = 'published';

ALTER TABLE business.menu_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.menu_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY menu_definitions_tenant_isolation
  ON business.menu_definitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.menu_definitions TO app_runtime;
