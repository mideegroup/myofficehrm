-- 0028 · target: business · kind: DDL — expand + RLS posture
-- business.tenant_settings — spec 03 §8 TenantSetting: tenant-scoped
-- key/value org settings; also the deployment's cached entitlement token
-- + feature-flag snapshot (D4) — the row request-time entitlement checks
-- read so they never touch catalog.
-- Shape: PRIMARY KEY (tenant_id, key) — one row per setting key per
-- tenant; the spec's key/value semantics favour per-key rows over a
-- singleton blob (settings are written/read independently).
CREATE TABLE business.tenant_settings (
  tenant_id  uuid        NOT NULL,
  key        text        NOT NULL,
  value      jsonb       NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, key),
  CONSTRAINT tenant_settings_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT tenant_settings_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT tenant_settings_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.tenant_settings FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_settings_tenant_isolation ON business.tenant_settings
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.tenant_settings TO app_runtime;
