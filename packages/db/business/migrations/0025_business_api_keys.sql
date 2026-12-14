-- 0025 · target: business · kind: DDL — expand + RLS posture
-- business.api_keys — spec 03 §3 ApiKey + adr/0009: each key belongs to
-- its api_user Tenant Security Principal and authorizes through that
-- principal's RBAC bindings (one permission path). keyHash only, raw key
-- never stored.
CREATE TABLE business.api_keys (
  tenant_id    uuid        NOT NULL,
  id           uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id        uuid        NOT NULL,
  principal_type text        GENERATED ALWAYS AS ('api_user') STORED,
  name         text        NOT NULL,
  key_hash     text        NOT NULL,
  expires_at   timestamptz,
  last_used_at timestamptz,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key_hash),
  CONSTRAINT api_keys_user_principal_type_fkey
    FOREIGN KEY (tenant_id, user_id, principal_type)
      REFERENCES business.users (tenant_id, id, user_type)
      ON DELETE RESTRICT,
  CONSTRAINT api_keys_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT api_keys_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT api_keys_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);


ALTER TABLE business.api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.api_keys FORCE ROW LEVEL SECURITY;

CREATE POLICY api_keys_tenant_isolation ON business.api_keys
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.api_keys TO app_runtime;
