-- 0012 · target: catalog · kind: DDL — expand
-- catalog.account_auth_events — spec 03 §2 AccountAuthEvent (adr/0008):
-- global login telemetry, the platform-side counterpart of the tenant
-- business.authentication_events (which records tenant entry).
-- platform_user_id is NULL when an attempt resolved to no Account; then
-- email_attempted carries the normalized attempted address (misses only
-- need it — Account erasure scrubs it).
--
-- Progressive lockout store (07 §1): the per-(account, ip) attempt count
-- is derived from recent failed `login` rows here within the policy
-- window — persistent and correct across api instances. The index below
-- is that window read.
--
-- 'email-change-revoke' is RESERVED, dormant vocabulary — the reversal
-- design was removed before release (adr/0008) and no writer exists.
--
-- Append-only for app_runtime (SELECT, INSERT): telemetry is never
-- rewritten at runtime. Owner-tier Account erasure scrubs
-- email_attempted — policy-coverage.json grantExceptions records the set.
CREATE TABLE catalog.account_auth_events (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid
                   REFERENCES catalog.platform_users (id)
                   ON DELETE RESTRICT,
  email_attempted  text,                 -- normalized; misses only
  event_type       text        NOT NULL
                   CHECK (event_type IN (
                     'login', 'logout', 'lockout',
                     'mfa-challenge', 'mfa-verify', 'mfa-enroll',
                     'mfa-confirm', 'mfa-disable', 'recovery-code',
                     'token-refresh', 'password-change',
                     'password-reset-request', 'password-reset',
                     'email-verify-request', 'email-verify',
                     'email-change-request', 'email-change',
                     'recovery-email-add', 'recovery-email-remove',
                     'email-change-revoke',
                     'invite-accept', 'select-tenant')),
  success          boolean     NOT NULL,
  failure_reason   text,
  ip               inet,
  user_agent       text,
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX account_auth_events_lockout_idx
  ON catalog.account_auth_events (platform_user_id, ip, created_at);

GRANT SELECT, INSERT ON catalog.account_auth_events TO app_runtime;
REVOKE UPDATE, DELETE ON catalog.account_auth_events FROM app_runtime;
