-- 0016 · target: business · kind: DDL — expand + RLS posture
-- business.user_roles — spec 03 §3 UserRole incl. the nullable scope
-- columns (scopeDepartmentId/scopeLocationId/scopeManagerId — nullable
-- now; dept/location/manager-scoped roles land later WITHOUT migration.
-- scopeManagerId powers team:read — resolves to the direct-report
-- subtree via Employee.managerId). Scope columns are VALUE REFERENCES —
-- Department/Location/Employee land with the org schema.
CREATE TABLE business.user_roles (
  tenant_id           uuid        NOT NULL,
  id                  uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id             uuid        NOT NULL,
  role_id             uuid        NOT NULL,
  scope_department_id uuid,
  scope_location_id   uuid,
  scope_manager_id    uuid,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  -- NULLS NOT DISTINCT: an unscoped (all-NULL) assignment is still one
  -- row per (user, role); scoped rows differ only when a scope differs.
  UNIQUE NULLS NOT DISTINCT (tenant_id, user_id, role_id,
          scope_department_id, scope_location_id, scope_manager_id),
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES business.users (tenant_id, id)
    ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, role_id)
    REFERENCES business.roles (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX user_roles_tenant_user_idx
  ON business.user_roles (tenant_id, user_id);

ALTER TABLE business.user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.user_roles FORCE ROW LEVEL SECURITY;

CREATE POLICY user_roles_tenant_isolation ON business.user_roles
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.user_roles TO app_runtime;
