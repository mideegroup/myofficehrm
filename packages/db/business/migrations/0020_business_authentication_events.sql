-- 0020 · target: business · kind: DDL — expand + RLS posture
-- business.authentication_events — spec 03 §3 AuthenticationEvent: login
-- auditing (07 §1) — auth attempts land here, success or failure.
-- Deliberately separate from org AuditLog (§8): different volume/
-- retention profile, feeds security-activity views. Rows are written
-- post-resolution — pre-tenant-resolution failures are platform-side
-- telemetry.
CREATE TABLE business.authentication_events (
  tenant_id      uuid        NOT NULL,
  id             uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id        uuid,                     -- nullable: failures may not
                                           -- resolve to a user. VALUE
                                           -- REFERENCE — security
                                           -- telemetry must survive a
                                           -- user hard-delete
  event_type     text        NOT NULL,     -- login | logout |
                                           -- mfa-challenge |
                                           -- token-refresh | ...
  success        boolean     NOT NULL,
  failure_reason text,
  ip             inet,
  user_agent     text,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE INDEX authentication_events_tenant_user_idx
  ON business.authentication_events (tenant_id, user_id);
CREATE INDEX authentication_events_tenant_created_idx
  ON business.authentication_events (tenant_id, created_at);

ALTER TABLE business.authentication_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.authentication_events FORCE ROW LEVEL SECURITY;

CREATE POLICY authentication_events_tenant_isolation ON business.authentication_events
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.authentication_events TO app_runtime;
