-- vN−1 query surface — user write shapes (invite + last-access update),
-- reshaped for adr/0009. The pre-release active human principal binds
-- its own id as the transitional platform_user_id placeholder until the
-- PR-C Account model lands; created_by=self satisfies the actor FK.
INSERT INTO business.users
  (tenant_id, id, platform_user_id, email, normalized_email,
   password_hash, display_name, status, created_by)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   '00000000-0000-0000-0000-000000000201',
   '00000000-0000-0000-0000-000000000201',
   'compat-probe@compat.invalid', 'compat-probe@compat.invalid',
   'compat-not-a-real-hash', 'Compat Probe', 'active',
   '00000000-0000-0000-0000-000000000201')
ON CONFLICT DO NOTHING;

UPDATE business.users
   SET last_access_at = now(),
       updated_by = '00000000-0000-0000-0000-000000000201',
       rowversion = rowversion + 1
 WHERE normalized_email = 'compat-probe@compat.invalid';
