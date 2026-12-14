-- 0003 · target: catalog · kind: DDL — expand
-- catalog.platform_sessions — spec 03 §2 PlatformSession (adr/0008): the
-- Account's global session and THE refresh credential (rotating,
-- strict single-live-token, reuse-detection revokes the family —
-- adr/0006 semantics). Tenant sessions (business.sessions) are children
-- by platform_session_id VALUE reference: revoking a platform session
-- (sign-out, password change, account disable) kills every tenant
-- session through the guard's psid liveness check.
-- mfa_verified_at is set when the second factor passed — MFA is verified
-- once per platform session (no double 2FA on tenant entry).
CREATE TABLE catalog.platform_sessions (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id   uuid        NOT NULL
                     REFERENCES catalog.platform_users (id)
                     ON DELETE RESTRICT,
  refresh_token_hash text        NOT NULL, -- sha256 of `<id>.<secret>`; raw never stored
  previous_refresh_token_hashes text[] NOT NULL DEFAULT '{}',
                                    -- sha256 of the newest 20 rotated-out
                                    -- credentials; replay inside that window
                                    -- is reuse, while a never-valid secret is
                                    -- not a family kill
  auth_method        text        NOT NULL DEFAULT 'password'
                     CHECK (auth_method IN ('password', 'sso')),
  mfa_verified_at    timestamptz,          -- second factor passed for this session
  device_info        text,
  user_agent         text,
  ip                 inet,
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_used_at       timestamptz,
  expires_at         timestamptz NOT NULL,
  revoked_at         timestamptz,          -- null while active
  revoked_reason     text
                     CHECK (revoked_reason IS NULL OR revoked_reason IN
                       ('user-signout', 'admin-revoke', 'reuse-detected',
                        'expired', 'credential-change'))
);

CREATE INDEX platform_sessions_platform_user_id_idx
  ON catalog.platform_sessions (platform_user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.platform_sessions TO app_runtime;
