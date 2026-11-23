-- 0004 · target: catalog · kind: DDL — expand
-- catalog.platform_sessions — spec 03 §2 PlatformSession: field shape
-- mirrors business.sessions (§3) minus tenant_id; belongs to the
-- platform-user auth domain, never tenant sessions.
CREATE TABLE catalog.platform_sessions (
  id                 uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id   uuid        NOT NULL
                     REFERENCES catalog.platform_users (id)
                     ON DELETE CASCADE,
  refresh_token_hash text        NOT NULL, -- hashed; raw never stored
  device_info        text,
  user_agent         text,
  ip                 inet,
  created_at         timestamptz NOT NULL DEFAULT now(),
  last_used_at       timestamptz,
  expires_at         timestamptz NOT NULL,
  revoked_at         timestamptz,          -- null while active
  revoked_reason     text
                     CHECK (revoked_reason IS NULL OR revoked_reason IN
                       ('user-signout', 'admin-revoke', 'reuse-detected', 'expired'))
);

CREATE INDEX platform_sessions_platform_user_id_idx
  ON catalog.platform_sessions (platform_user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.platform_sessions TO app_runtime;
