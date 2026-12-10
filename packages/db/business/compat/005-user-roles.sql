-- vN−1 query surface — the role-binding upsert the previous release ran
-- (ensureUserRole before user_roles.scope_group_id landed): the ON
-- CONFLICT target is the SIX-column scope key. PostgreSQL infers the
-- arbiter by exact column match, so this shape fails loudly if an
-- expand drops the old unique before its contract phase — the
-- regression gate for the user_roles scope-group dual-arbiter window.
INSERT INTO business.roles (tenant_id, key, name)
VALUES (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
        'compat-probe-role', 'Compat Probe Role')
ON CONFLICT (tenant_id, key) DO NOTHING;

INSERT INTO business.user_roles
  (tenant_id, user_id, role_id,
   scope_department_id, scope_location_id, scope_manager_id)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'),
   (SELECT id FROM business.roles
     WHERE key = 'compat-probe-role'),
   NULL, NULL, NULL)
ON CONFLICT (tenant_id, user_id, role_id,
             scope_department_id, scope_location_id, scope_manager_id)
DO NOTHING;
