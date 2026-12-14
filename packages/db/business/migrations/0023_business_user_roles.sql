-- 0023 · target: business · kind: DDL — expand + RLS posture
-- business.user_roles — spec 03 §3 UserRole with explicit scope_type
-- (adr/0009): all/self rows carry no scope bounds; scoped rows carry at
-- least one. scopeManagerId powers team:read — it resolves to the
-- direct-report subtree via Employee.managerId. The composite scope FKs
-- cannot be declared inline because departments/locations/employees/
-- scope_groups are created later; they land as ALTERs in those tables'
-- create migrations.
CREATE TABLE business.user_roles (
  tenant_id           uuid        NOT NULL,
  id                  uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id             uuid        NOT NULL,
  role_id             uuid        NOT NULL,
  scope_type           text        NOT NULL DEFAULT 'all',
  scope_department_id uuid,
  scope_location_id   uuid,
  scope_manager_id    uuid,
  scope_group_id       uuid,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id)
      REFERENCES business.roles (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT user_roles_scope_type_check CHECK (scope_type IN ('all', 'self', 'scoped')),
  CONSTRAINT user_roles_scope_shape_check CHECK (
      (scope_type IN ('all', 'self') AND
       scope_department_id IS NULL AND scope_location_id IS NULL AND
       scope_manager_id IS NULL AND scope_group_id IS NULL) OR
      (scope_type = 'scoped' AND
       (scope_department_id IS NOT NULL OR scope_location_id IS NOT NULL OR
        scope_manager_id IS NOT NULL OR scope_group_id IS NOT NULL))
    ),
  CONSTRAINT user_roles_tenant_id_user_id_role_id_scope_key UNIQUE NULLS NOT DISTINCT (
      tenant_id, user_id, role_id, scope_type,
      scope_department_id, scope_location_id, scope_manager_id, scope_group_id
    ),
  CONSTRAINT user_roles_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT user_roles_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT user_roles_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX user_roles_tenant_user_idx
  ON business.user_roles (tenant_id, user_id);
CREATE INDEX user_roles_tenant_scope_group_idx
  ON business.user_roles (tenant_id, scope_group_id);

ALTER TABLE business.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.user_roles FORCE ROW LEVEL SECURITY;

CREATE POLICY user_roles_tenant_isolation ON business.user_roles
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.user_roles TO app_runtime;
