-- 0024 · target: business · kind: DDL — expand + RLS posture
-- business.sessions — spec 03 §3 Session (tenant session — adr/0008):
-- the child of a catalog PlatformSession for ONE tenant. It carries NO
-- refresh credential — refresh is platform-level (catalog.platform_sessions).
-- platform_session_id is a VALUE reference (03 §12 — no cross-domain FK);
-- the guard re-checks its liveness through the PLATFORM_SESSION_DIRECTORY
-- port, so global sign-out / password change / Account disable kills
-- every tenant session, while a tenant admin's revoke here touches only
-- this tenant. mfa_satisfied_at copies the platform session's
-- mfa_verified_at at entry; idle_expires_at/expires_at come from the
-- tenant SecurityPolicy (expires_at = min(platform expiry, entry +
-- session_absolute_minutes)). Admin "active sessions" views and
-- security-event audit read this table (07).
--
-- Create-or-reuse anchor: at most ONE live tenant session per platform
-- session per tenant (partial unique below). select-tenant revokes an
-- expired row first ('expired'), then INSERT … ON CONFLICT DO NOTHING
-- and re-reads — concurrent entries converge on one live session.

CREATE TABLE business.sessions (
  tenant_id           uuid        NOT NULL,
  id                  uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id             uuid        NOT NULL,
  -- VALUE ref → catalog.platform_sessions.id
  platform_session_id uuid        NOT NULL,
  -- copied from the platform session at entry
  mfa_satisfied_at    timestamptz,
  device_info         text,
  user_agent          text,
  ip                  inet,
  -- touched (throttled) by the guard
  last_used_at        timestamptz,
  -- SecurityPolicy.session_idle_minutes
  idle_expires_at     timestamptz NOT NULL,
  expires_at          timestamptz NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  -- null while active
  revoked_at          timestamptz,
  revoked_reason      text
                        CHECK (revoked_reason IS NULL OR revoked_reason IN
                          ('user-signout', 'admin-revoke', 'expired',
                           'credential-change', 'principal-revoked')),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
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

-- One live tenant session per (tenant, platform session) — partial so the
-- same platform session can re-enter after its tenant session dies.
CREATE UNIQUE INDEX sessions_tenant_platform_session_live_key
  ON business.sessions (tenant_id, platform_session_id)
  WHERE revoked_at IS NULL;

-- select-tenant's administrative-revocation barrier is a small partial
-- lookup, never a scan over the tenant's session history.
CREATE INDEX sessions_tenant_platform_admin_revoked_idx
  ON business.sessions (tenant_id, platform_session_id)
  WHERE revoked_reason = 'admin-revoke';

ALTER TABLE business.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY sessions_tenant_isolation ON business.sessions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.sessions TO app_runtime;
