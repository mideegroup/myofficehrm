-- vN−1 query surface — session lifecycle shapes (issue + list active).
INSERT INTO business.sessions
  (tenant_id, user_id, refresh_token_hash, user_agent, expires_at)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'),
   'compat-not-a-real-hash', 'compat-harness', now() + interval '14 days');

SELECT id, user_id, device_info, user_agent, ip, created_at,
       last_used_at, expires_at, revoked_at, revoked_reason
  FROM business.sessions
 WHERE revoked_at IS NULL
 ORDER BY created_at;
