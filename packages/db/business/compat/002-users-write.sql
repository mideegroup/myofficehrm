-- vN−1 query surface — user write shapes (invite + last-login update).
INSERT INTO business.users
  (tenant_id, email, normalized_email, password_hash, display_name, status)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   'compat-probe@compat.invalid', 'compat-probe@compat.invalid',
   'compat-not-a-real-hash', 'Compat Probe', 'active');

UPDATE business.users
   SET last_login_at = now()
 WHERE normalized_email = 'compat-probe@compat.invalid';
