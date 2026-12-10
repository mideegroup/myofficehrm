-- 0019 · target: business · kind: DDL — expand + RLS posture
-- business.api_keys — spec 03 §3 ApiKey: scoped JSONB permission keys;
-- keyHash only, raw key never stored.
CREATE TABLE business.api_keys (
  tenant_id    uuid        NOT NULL,
  id           uuid        NOT NULL DEFAULT gen_random_uuid(),
  name         text        NOT NULL,
  key_hash     text        NOT NULL,
  scopes       jsonb       NOT NULL DEFAULT '[]'::jsonb, -- permission keys
  expires_at   timestamptz,
  last_used_at timestamptz,
  created_by   uuid        NOT NULL,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key_hash),
  FOREIGN KEY (tenant_id, created_by)
    REFERENCES business.users (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX api_keys_tenant_created_by_idx
  ON business.api_keys (tenant_id, created_by);

ALTER TABLE business.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.api_keys FORCE ROW LEVEL SECURITY;

CREATE POLICY api_keys_tenant_isolation ON business.api_keys
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.api_keys TO app_runtime;
