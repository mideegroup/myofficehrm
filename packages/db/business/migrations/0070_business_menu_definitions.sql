-- 0070 · target: business · kind: DDL — expand + RLS posture
-- business.menu_definitions — config-engine §2.4 + §7: ONE canonical
-- menu artifact per (tenant, key) plus at most one ephemeral workspace
-- row under the same key. `key` is the server-minted artifact slug
-- (internal plumbing only); `name` is the tenant-visible label and lives
-- ONLY on the canonical row. Publish IS apply across artifacts, so the
-- singleton-publish partial unique is per tenant. Status/schemaVersion
-- semantics are the canonical+workspace machine (§7); superseded version
-- history is deliberately absent for menus.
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

CREATE TABLE business.menu_definitions (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  key            text NOT NULL,
  name           text,
  version        integer NOT NULL,
  status         text NOT NULL DEFAULT 'draft',
  is_workspace   boolean NOT NULL DEFAULT false,
  base_version   integer,
  schema_version integer NOT NULL,
  idempotency_key  text,
  idempotency_fingerprint text,
  published_at   timestamptz,
  -- value ref → users
  published_by   uuid,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (key ~ '^[a-z][a-z0-9-]{0,63}$'),
  CONSTRAINT menu_definitions_name_check
      CHECK ((is_workspace AND name IS NULL) OR
             (NOT is_workspace AND name IS NOT NULL AND length(btrim(name)) BETWEEN 1 AND 200)),
  CONSTRAINT menu_definitions_workspace_base_version_check
      CHECK ((is_workspace AND base_version IS NOT NULL AND base_version > 0) OR
             (NOT is_workspace AND base_version IS NULL)),
  CONSTRAINT menu_definitions_workspace_status_check
      CHECK (NOT is_workspace OR status = 'draft'),
  CHECK (version > 0),
  CHECK (status IN ('draft', 'published', 'suspended')),
  CHECK (schema_version > 0),
  CONSTRAINT menu_definitions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT menu_definitions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT menu_definitions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT menu_definitions_published_by_actor_fkey
    FOREIGN KEY (tenant_id, published_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- §7.1/§15: exactly one canonical artifact row per logical key, across
-- visibility states (hard delete is the only way the key leaves the
-- uniqueness domain).
CREATE UNIQUE INDEX menu_definitions_one_canonical_per_key
  ON business.menu_definitions (tenant_id, key)
  WHERE NOT is_workspace;

-- §7.5: at most one editing copy per canonical artifact. The row itself
-- is the artifact lock; its created_by/created_at project as the lock
-- owner/timestamp.
CREATE UNIQUE INDEX menu_definitions_one_workspace_per_key
  ON business.menu_definitions (tenant_id, key)
  WHERE is_workspace;

-- §7.1: at most one published menu per tenant. Publishing a sibling
-- suspends the incumbent in the same transaction; workspaces never carry
-- status='published' (the workspace-status CHECK above), so this predicate
-- needs no is_workspace clause.
CREATE UNIQUE INDEX menu_definitions_one_published_per_tenant
  ON business.menu_definitions (tenant_id)
  WHERE status = 'published';

-- §7.1: menu names are unique per tenant across every non-hard-deleted
-- canonical artifact — active, archived, and purged-restorable rows all
-- hold their names. The NOT-workspace predicate remains explicit even
-- though workspace names are NULL: it documents the domain and backstops
-- a future nullable-name shape change.
CREATE UNIQUE INDEX menu_definitions_folded_name_per_tenant
  ON business.menu_definitions (tenant_id, lower(btrim(name)))
  WHERE NOT is_workspace;

CREATE UNIQUE INDEX menu_definitions_tenant_idempotency_key
  ON business.menu_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.menu_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.menu_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY menu_definitions_tenant_isolation
  ON business.menu_definitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.menu_definitions TO app_runtime;
