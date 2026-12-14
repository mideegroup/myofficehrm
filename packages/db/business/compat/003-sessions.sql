-- vN−1 query surface — tenant-session shapes (adr/0008): select-tenant's
-- create-or-reuse (revoke expired → insert ON CONFLICT DO NOTHING →
-- re-read the live row) and the admin "active sessions" list. The
-- platform session id is a VALUE ref to catalog.platform_sessions.
UPDATE business.sessions
   SET revoked_at = now(), revoked_reason = 'expired'
 WHERE platform_session_id = '00000000-0000-0000-0000-0000000002b1'
   AND revoked_at IS NULL
   AND (expires_at <= now() OR idle_expires_at <= now());

INSERT INTO business.sessions
  (tenant_id, user_id, platform_session_id, user_agent,
   last_used_at, idle_expires_at, expires_at, created_by)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'),
   '00000000-0000-0000-0000-0000000002b1', 'compat-harness',
   now(), now() + interval '60 minutes', now() + interval '12 hours',
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'))
ON CONFLICT DO NOTHING;

SELECT id, user_id, platform_session_id, mfa_satisfied_at
  FROM business.sessions
 WHERE platform_session_id = '00000000-0000-0000-0000-0000000002b1'
   AND revoked_at IS NULL;

SELECT id, user_id, device_info, user_agent, ip, created_at,
       last_used_at, idle_expires_at, expires_at, revoked_at, revoked_reason
  FROM business.sessions
 WHERE revoked_at IS NULL
 ORDER BY created_at;
