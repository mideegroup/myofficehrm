-- 0017 · target: business · kind: DDL — expand + RLS posture
-- business.sessions — spec 03 §3 Session: expiry + rotation on use;
-- revocation sets revokedAt + revokedReason. Admin "active sessions"
-- views and security-event audit read this table (07).
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.sessions.revoked_reason gains 'credential-change' — the
-- honest reason for session termination on password change/reset
-- (P1-T4; spec 03 §3 Session comment updated to match). Expand-only:
-- every value N-1 code can write still satisfies the widened CHECK,
-- so running old code against the new constraint is safe.

CREATE TABLE business.sessions (
  tenant_id          uuid        NOT NULL,
  id                 uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id            uuid        NOT NULL,
  -- hashed; raw never stored
  refresh_token_hash text        NOT NULL,
  device_info        text,
  user_agent         text,
  ip                 inet,
  last_used_at       timestamptz,
  expires_at         timestamptz NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  -- null while active
  revoked_at         timestamptz,
  revoked_reason     text
                       CHECK (revoked_reason IS NULL OR revoked_reason IN
                         ('user-signout', 'admin-revoke', 'reuse-detected', 'expired', 'credential-change')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT sessions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT sessions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT sessions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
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
