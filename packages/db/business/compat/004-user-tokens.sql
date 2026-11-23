-- vN−1 query surface — invite-token shape (issue + consume-by-hash).
INSERT INTO business.user_tokens
  (tenant_id, user_id, type, token_hash, expires_at, status)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'),
   'invite', 'compat-not-a-real-hash', now() + interval '7 days', 'pending');

UPDATE business.user_tokens
   SET used_at = now(), status = 'used'
 WHERE token_hash = 'compat-not-a-real-hash';
