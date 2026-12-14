-- 0022 · target: business · kind: DDL — expand + RLS posture
-- business.role_permissions — spec 03 §3 RolePermission: the role↔
-- permission join. Both legs are composite FKs — a tenant's rows form a
-- closed subgraph (spec 03 §11, migration-runner.md §10).
CREATE TABLE business.role_permissions (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  role_id       uuid NOT NULL,
  permission_id uuid NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, role_id, permission_id),
  FOREIGN KEY (tenant_id, role_id)
      REFERENCES business.roles (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, permission_id)
      REFERENCES business.permissions (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT role_permissions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT role_permissions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT role_permissions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.role_permissions FORCE ROW LEVEL SECURITY;

CREATE POLICY role_permissions_tenant_isolation ON business.role_permissions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.role_permissions TO app_runtime;
