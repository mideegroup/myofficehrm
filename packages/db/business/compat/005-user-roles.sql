-- vN−1 query surface — role binding with adr/0009's explicit scope_type
-- and consolidated eight-column NULLS NOT DISTINCT arbiter. An all-NULL
-- bound set is valid only as scope_type='all'; it no longer implies the
-- tenant-wide mode.
INSERT INTO business.roles (tenant_id, key, name)
VALUES (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
        'compat-probe-role', 'Compat Probe Role')
ON CONFLICT (tenant_id, key) DO NOTHING;

INSERT INTO business.user_roles
  (tenant_id, user_id, role_id, scope_type,
   scope_department_id, scope_location_id, scope_manager_id, scope_group_id)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'),
   (SELECT id FROM business.roles
     WHERE key = 'compat-probe-role'),
   'all',
   NULL, NULL, NULL, NULL)
ON CONFLICT (tenant_id, user_id, role_id, scope_type,
             scope_department_id, scope_location_id, scope_manager_id,
             scope_group_id)
DO NOTHING;
