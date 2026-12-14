-- vN−1 query surface — invite-token shape (adr/0008 — the tenant-side
-- token is invite-only): issue bound to the invited principal, then
-- consume-by-hash recording the accepting Account (VALUE ref).
INSERT INTO business.user_tokens
  (tenant_id, user_id, type, token_hash, expires_at, status, invited_by,
   created_by)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'),
   'invite', 'compat-not-a-real-hash', now() + interval '7 days', 'pending',
   '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000001');

UPDATE business.user_tokens
   SET used_at = now(), accepted_at = now(),
       accepted_platform_user_id = '00000000-0000-0000-0000-0000000002a1',
       status = 'used'
 WHERE token_hash = 'compat-not-a-real-hash';
