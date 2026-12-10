-- 0010 · target: business · kind: DDL — expand + RLS posture
-- business.users — spec 03 §3 User: credentials/MFA are tenant-scoped
-- rows in the shared business DB (F7 amended, adr/0007). Full §3 field
-- list incl. lockout/expiry state (failedLoginAttempts/lockedUntil →
-- PasswordPolicy.lockout*; lastPasswordChangeAt → expiryDays) and
-- deleted_at (spec 03 §10 — User carries soft delete).
-- PK leads with tenant_id (spec 03 §11) — every business-internal FK
-- gets its composite (tenant_id, id) target. Uniques are tenant-scoped.
CREATE TABLE business.users (
  tenant_id               uuid        NOT NULL, -- value ref to
                                       -- catalog.tenants — spec 03 §12:
                                       -- no cross-domain FKs
  id                      uuid        NOT NULL DEFAULT gen_random_uuid(),
  email                   text        NOT NULL, -- display form
  normalized_email        text        NOT NULL, -- uniqueness key
  email_verified_at       timestamptz,          -- null until verified
  password_hash           text        NOT NULL,
  display_name            text        NOT NULL,
  status                  text        NOT NULL
                          CHECK (status IN ('invited', 'active', 'disabled')),
  failed_login_attempts   integer     NOT NULL DEFAULT 0,
  locked_until            timestamptz,          -- null while unlocked
  last_password_change_at timestamptz,
  mfa_enabled             boolean     NOT NULL DEFAULT false,
  totp_secret             text,                 -- encrypted at rest (§9)
  last_login_at           timestamptz,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  deleted_at              timestamptz,          -- soft delete (§10)
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, normalized_email)
);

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
GRANT SELECT, INSERT, UPDATE, DELETE ON business.users TO app_runtime;
