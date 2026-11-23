-- 0017 · target: business · kind: DDL — expand + RLS posture
-- business.sessions — spec 03 §3 Session: expiry + rotation on use;
-- revocation sets revokedAt + revokedReason. Admin "active sessions"
-- views and security-event audit read this table (07).
CREATE TABLE business.sessions (
  tenant_id          uuid        NOT NULL,
  id                 uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id            uuid        NOT NULL,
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
                       ('user-signout', 'admin-revoke', 'reuse-detected', 'expired')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES business.users (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX sessions_tenant_user_idx
  ON business.sessions (tenant_id, user_id);

ALTER TABLE business.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY sessions_tenant_isolation ON business.sessions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.sessions TO app_runtime;
