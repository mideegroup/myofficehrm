-- 0010 · target: business · kind: DDL — expand + RLS posture
-- business.users — adr/0009 Tenant Security Principal: one tenant-owned
-- principal row for interactive users, API users, system jobs, and support
-- access. In PR-B the legacy tenant credential/MFA columns remain only as
-- the transitional pre-PR-C auth store; the catalog Account/token-exchange
-- consolidation retires them later. Contact email is nullable tenant data,
-- platform_user_id is the VALUE reference to the catalog Account (03 §12 —
-- no cross-domain FK), and soft-delete/erasure state follows spec 03 §10.
-- PK leads with tenant_id (spec 03 §11) — every business-internal FK
-- gets its composite (tenant_id, id) target. Uniques are tenant-scoped.
CREATE TABLE business.users (
  -- value ref to
  -- catalog.tenants — spec 03 §12:
  -- no cross-domain FKs
  tenant_id               uuid        NOT NULL,
  id                      uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_type              text        NOT NULL DEFAULT 'user',
  platform_user_id       uuid,
  is_visible             boolean     NOT NULL DEFAULT true,
  email                   text,
  normalized_email        text,
  -- null until verified
  email_verified_at       timestamptz,
  password_hash           text        NOT NULL,
  display_name            text        NOT NULL,
  status                  text        NOT NULL,
  failed_login_attempts   integer     NOT NULL DEFAULT 0,
  -- null while unlocked
  locked_until            timestamptz,
  last_password_change_at timestamptz,
  mfa_enabled             boolean     NOT NULL DEFAULT false,
  -- encrypted at rest (§9)
  totp_secret             text,
  last_access_at          timestamptz,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT users_tenant_id_id_user_type_key UNIQUE (tenant_id, id, user_type),
  CONSTRAINT users_user_type_check CHECK (user_type IN ('user', 'api_user', 'system_job', 'support')),
  CONSTRAINT users_status_check CHECK (status IN ('invited', 'active', 'disabled', 'revoked')),
  CONSTRAINT users_nonhuman_account_check CHECK (user_type NOT IN ('api_user', 'system_job') OR platform_user_id IS NULL),
  CONSTRAINT users_system_job_visibility_check CHECK (user_type <> 'system_job' OR NOT is_visible),
  CONSTRAINT users_invited_shape_check CHECK (status <> 'invited' OR (user_type = 'user' AND platform_user_id IS NULL AND email IS NOT NULL)),
  CONSTRAINT users_active_account_check CHECK (status <> 'active' OR user_type NOT IN ('user', 'support') OR platform_user_id IS NOT NULL),
  CONSTRAINT users_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE NO ACTION,
  CONSTRAINT users_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE NO ACTION,
  CONSTRAINT users_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE NO ACTION
);

-- One principal per Account per tenant; NULL platform_user_id values never compete.
CREATE UNIQUE INDEX users_tenant_platform_user_key
  ON business.users (tenant_id, platform_user_id)
  WHERE platform_user_id IS NOT NULL;

-- The contact/invite email reserves its namespace only while the principal
-- is live — a revoked/anonymised principal releases it (03 §10 exception).
CREATE UNIQUE INDEX users_tenant_normalized_email_live_key
  ON business.users (tenant_id, normalized_email)
  WHERE status <> 'revoked' AND normalized_email IS NOT NULL;

-- adr/0007 condition 1 / spec 03 §11: ENABLE + FORCE — the owner is
-- subject to policy too, so every cross-tenant data step iterates tenant
-- context (migration-runner.md §8). SARGABLE predicate: casting the
-- GUC, not the column, keeps (tenant_id, …) index leading intact.
ALTER TABLE business.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.users FORCE ROW LEVEL SECURITY;

CREATE POLICY users_tenant_isolation ON business.users
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- DML only — app_runtime never owns, alters, or grants (adr/0007 cond 2).
-- Principals are never hard-deleted at runtime (adr/0009): owner-tier
-- teardown/erasure can delete them; app_runtime cannot.
GRANT SELECT, INSERT, UPDATE ON business.users TO app_runtime;
REVOKE DELETE ON business.users FROM app_runtime;
