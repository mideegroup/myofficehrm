-- vN−1 query surface — principal write shapes (adr/0008/0009): the
-- tenant-side invite creates an `invited` principal with NO Account;
-- invite acceptance links the accepting Account (a VALUE ref) and turns
-- it `active`; tenant entry stamps last_access_at. created_by stamps the
-- seeded system principal (actor FK).
INSERT INTO business.users
  (tenant_id, id, email, normalized_email, display_name, status, created_by)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   '00000000-0000-0000-0000-000000000201',
   'compat-probe@compat.invalid', 'compat-probe@compat.invalid',
   'Compat Probe', 'invited',
   '00000000-0000-0000-0000-000000000001')
ON CONFLICT DO NOTHING;

UPDATE business.users
   SET platform_user_id = '00000000-0000-0000-0000-0000000002a1',
       status = 'active',
       updated_by = '00000000-0000-0000-0000-000000000201',
       rowversion = rowversion + 1
 WHERE id = '00000000-0000-0000-0000-000000000201'
   AND status = 'invited'
   AND platform_user_id IS NULL;

UPDATE business.users
   SET last_access_at = now(),
       updated_by = '00000000-0000-0000-0000-000000000201',
       rowversion = rowversion + 1
 WHERE normalized_email = 'compat-probe@compat.invalid';
