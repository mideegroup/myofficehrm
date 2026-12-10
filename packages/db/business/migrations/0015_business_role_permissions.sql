-- 0015 · target: business · kind: DDL — expand + RLS posture
-- business.role_permissions — spec 03 §3 RolePermission: the role↔
-- permission join. Both legs are composite FKs — a tenant's rows form a
-- closed subgraph (spec 03 §11, migration-runner.md §10).
CREATE TABLE business.role_permissions (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  role_id       uuid NOT NULL,
  permission_id uuid NOT NULL,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, role_id, permission_id),
  FOREIGN KEY (tenant_id, role_id)
    REFERENCES business.roles (tenant_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, permission_id)
    REFERENCES business.permissions (tenant_id, id)
    ON DELETE CASCADE
);

ALTER TABLE business.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.role_permissions FORCE ROW LEVEL SECURITY;

CREATE POLICY role_permissions_tenant_isolation ON business.role_permissions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.role_permissions TO app_runtime;
