-- 0026 · target: business · kind: DDL — expand + RLS posture
-- business.authentication_events — spec 03 §3 AuthenticationEvent:
-- tenant-ENTRY auditing (07 §1, adr/0008) — select-tenant attempts,
-- tenant-session revocations, MFA step-up outcomes, principal status
-- changes and invite issue/accept land here, success or failure. Global
-- login telemetry (password, MFA, refresh, reset) is the catalog
-- account_auth_events. Deliberately separate from org AuditLog (§8):
-- different volume/retention profile, feeds security-activity views.
CREATE TABLE business.authentication_events (
  tenant_id      uuid        NOT NULL,
  id             uuid        NOT NULL DEFAULT gen_random_uuid(),
  -- nullable: an attempt may not
  -- resolve to a principal
  user_id        uuid,
  event_type     text        NOT NULL
                   CHECK (event_type IN ('tenant-entry', 'tenant-session-revoke',
                                         'mfa-step-up', 'principal-status-change',
                                         'invite-issue', 'invite-accept')),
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
