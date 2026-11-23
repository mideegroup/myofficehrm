-- 0005 · target: catalog · kind: DDL — expand
-- catalog.entitlements — spec 03 §2 Entitlement: the catalog-managed
-- entitlement record (D4). Request-time checks read the tenant-scoped
-- TenantSetting snapshot in business (spec 02 §4), never this table —
-- this is the source the snapshot fans in from.
CREATE TABLE catalog.entitlements (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid        NOT NULL
                   REFERENCES catalog.tenants (id),
  plan_code        text        NOT NULL,
  features         jsonb       NOT NULL DEFAULT '{}'::jsonb, -- resolved flags
  license_token_id text,                   -- signed token ref where applicable
  valid_until      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.entitlements TO app_runtime;
