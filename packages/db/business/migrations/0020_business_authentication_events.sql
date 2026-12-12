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
  -- nullable: failures may not
  -- resolve to a principal
  user_id        uuid,
  -- login | logout |
  -- mfa-challenge |
  -- token-refresh | ...
  event_type     text        NOT NULL,
  success        boolean     NOT NULL,
  failure_reason text,
  ip             inet,
  user_agent     text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT authentication_events_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT authentication_events_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT authentication_events_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT authentication_events_user_id_actor_fkey
    FOREIGN KEY (tenant_id, user_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX authentication_events_tenant_created_idx
  ON business.authentication_events (tenant_id, created_at);

ALTER TABLE business.authentication_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.authentication_events FORCE ROW LEVEL SECURITY;

CREATE POLICY authentication_events_tenant_isolation ON business.authentication_events
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.authentication_events TO app_runtime;
