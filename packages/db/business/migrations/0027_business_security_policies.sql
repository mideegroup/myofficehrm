-- 0027 · target: business · kind: DDL — expand + RLS posture
-- business.security_policies — spec 03 §3 SecurityPolicy (was
-- PasswordPolicy — adr/0008): the tenant-level ENTRY policy, a singleton
-- per tenant (UNIQUE (tenant_id)); a second row would be ambiguous config.
-- Tenant admins edit it via withTenant(); select-tenant evaluates it in
-- the same transaction as the authoritative principal check (request-
-- time checks read business, never catalog). Typed columns — fixed, known
-- keys are not "genuinely dynamic values" (00 §3 relational-first).
--
--   require_mfa / allowed_mfa_methods — not enrolled → MFA_ENROLLMENT_
--     REQUIRED; enrolled but the platform session not MFA-verified →
--     MFA_STEP_UP_REQUIRED; verified → enter (no double 2FA).
--   session_idle_minutes / session_absolute_minutes — tenant session
--     idle/absolute expiry.
--   sso_enforced — reserved; inert until the SSO pack (entry is denied
--     while set — there is no SSO path yet).
--   min_password_length / required_password_classes (bitmask
--     lower=1|upper=2|digit=4|special=8) / max_password_age_days — vs the
--     Account's non-secret password profile + last change; a failure
--     returns passwordChangeRequired for this tenant, never a silent pass.
--
-- The credential itself (complexity floor, history, lockout) is the
-- platform credential policy (catalog.platform_settings
-- `account.password_policy`) — tenant lockout/history knobs are retired
-- (one credential, one lockout).
CREATE TABLE business.security_policies (
  tenant_id                 uuid        NOT NULL,
  id                        uuid        NOT NULL DEFAULT gen_random_uuid(),
  require_mfa               boolean     NOT NULL DEFAULT false,
  allowed_mfa_methods       text[]      NOT NULL DEFAULT '{totp}'
                              CHECK (allowed_mfa_methods <@ ARRAY['totp']::text[]),
  session_idle_minutes      integer     NOT NULL DEFAULT 60
                              CHECK (session_idle_minutes > 0),
  session_absolute_minutes  integer     NOT NULL DEFAULT 720
                              CHECK (session_absolute_minutes > 0),
  sso_enforced              boolean     NOT NULL DEFAULT false,
  min_password_length       smallint    NOT NULL DEFAULT 12
                              CHECK (min_password_length > 0),
  required_password_classes smallint    NOT NULL DEFAULT 0
                              CHECK (required_password_classes BETWEEN 0 AND 15),
  max_password_age_days     integer
                              CHECK (max_password_age_days IS NULL OR max_password_age_days > 0),
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id),
  CONSTRAINT security_policies_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT security_policies_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT security_policies_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.security_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.security_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY security_policies_tenant_isolation ON business.security_policies
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.security_policies TO app_runtime;
