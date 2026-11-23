-- 0006 · target: business · kind: DDL
-- business.sessions — spec 03 v0.5 §3 Session: id, tenant_id, userId,
-- refreshTokenHash, deviceInfo, userAgent, ip, createdAt, lastUsedAt,
-- expiresAt, revokedAt, revokedReason.
-- Demonstrates the composite-FK convention: (tenant_id, user_id)
-- REFERENCES users (tenant_id, id) ON DELETE CASCADE — a tenant's rows
-- form a closed subgraph, which is what Phase-1+ scoped row delete and
-- per-tenant export/delete/crypto-shred build on (spec 03 §11, adr/0007
-- condition 12).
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
  revoked_reason     text,                 -- user-signout | admin-revoke | reuse-detected | expired
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES business.users (tenant_id, id)
    ON DELETE CASCADE
);

ALTER TABLE business.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.sessions FORCE ROW LEVEL SECURITY;

CREATE POLICY sessions_tenant_isolation ON business.sessions
  FOR ALL
  USING      (tenant_id::text = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));

GRANT SELECT, INSERT, UPDATE, DELETE ON business.sessions TO app_runtime;
