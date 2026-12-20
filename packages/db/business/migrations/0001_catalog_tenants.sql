-- 0001 · target: catalog · kind: DDL — expand
-- catalog.tenants — spec 03 §2 field list: id, slug, name, status,
-- region, planCode, isolationTier, dbClusterKey, createdAt, updatedAt,
-- deletedAt.
-- Platform-global: NO tenant_id, NO RLS (adr/0007 — catalog tables are
-- never tenant-scoped). Placement metadata is logical only: db_cluster_key
-- resolves against env-configured cluster URLs at runtime, never connection
-- material in the catalog (adr/0010). No dbName/dbHostRef/schemaVersion —
-- one shared business schema at one version per deployment (spec 03 §2,
-- adr/0007); per-cluster migration iteration remains deferred.
CREATE TABLE catalog.tenants (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  slug           text        NOT NULL, -- subdomain-per-tenant on SaaS (F13)
  name           text        NOT NULL,
  status         text        NOT NULL
                 CHECK (status IN ('provisioning', 'active', 'suspended', 'deleting')),
  region         text        NOT NULL, -- data-residency routing for dedicated tier
  plan_code      text        NOT NULL,
  isolation_tier text        NOT NULL DEFAULT 'shared',
  db_cluster_key text        NOT NULL DEFAULT 'default',
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,          -- soft delete (spec 03 §10)
  CONSTRAINT tenants_isolation_tier_check
    CHECK (isolation_tier IN ('shared', 'dedicated'))
);

-- Unique while live: deleting a tenant frees its slug for re-use.
CREATE UNIQUE INDEX tenants_slug_key
  ON catalog.tenants (slug)
  WHERE deleted_at IS NULL;

-- Runtime role gets DML only — provisioning INSERTs tenants and
-- tenant reads go through the platform executor as app_runtime.
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.tenants TO app_runtime;
