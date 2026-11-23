-- 0001 · target: catalog · kind: DDL
-- catalog.tenants — spec 03 v0.5 §2 field list: id, slug, name, status,
-- region, planCode, createdAt, updatedAt, deletedAt.
-- Platform-global: NO tenant_id, NO RLS (adr/0007 — catalog tables are
-- never tenant-scoped). No dbName/dbHostRef/schemaVersion — one shared
-- business schema at one version per deployment (spec 03 §2).
CREATE TABLE catalog.tenants (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  slug        text        NOT NULL, -- subdomain-per-tenant on SaaS
  name        text        NOT NULL,
  status      text        NOT NULL, -- provisioning | active | suspended | deleting
  region      text        NOT NULL, -- data-residency routing for dedicated tier
  plan_code   text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  deleted_at  timestamptz             -- soft delete (spec 03 §10)
);

CREATE UNIQUE INDEX tenants_slug_key
  ON catalog.tenants (slug)
  WHERE deleted_at IS NULL;

-- Runtime role gets DML only — provisioning INSERTs tenants and
-- tenant reads go through the platform executor as app_runtime.
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.tenants TO app_runtime;
