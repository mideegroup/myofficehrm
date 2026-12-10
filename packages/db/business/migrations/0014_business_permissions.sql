-- 0014 · target: business · kind: DDL — expand + RLS posture
-- business.permissions — spec 03 §3 Permission: key is resource:action
-- (e.g. employee:read, compensation:read, field:salary:read).
CREATE TABLE business.permissions (
  tenant_id   uuid        NOT NULL,
  id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  key         text        NOT NULL,
  description text,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key)
);

ALTER TABLE business.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.permissions FORCE ROW LEVEL SECURITY;

CREATE POLICY permissions_tenant_isolation ON business.permissions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.permissions TO app_runtime;
