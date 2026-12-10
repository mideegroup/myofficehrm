-- 0013 · target: business · kind: DDL — expand + RLS posture
-- business.roles — spec 03 §3 Role.
CREATE TABLE business.roles (
  tenant_id   uuid        NOT NULL,
  id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  key         text        NOT NULL,
  name        text        NOT NULL,
  description text,
  is_system   boolean     NOT NULL DEFAULT false,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key)
);

ALTER TABLE business.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.roles FORCE ROW LEVEL SECURITY;

CREATE POLICY roles_tenant_isolation ON business.roles
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.roles TO app_runtime;
