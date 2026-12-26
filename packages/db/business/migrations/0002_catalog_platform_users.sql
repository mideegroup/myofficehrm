-- 0002 · target: catalog · kind: DDL — expand
-- catalog.platform_users — spec 03 §2 Account (adr/0008): every person's
-- ONE global login, across every tenant they belong to. The table name is
-- kept; its meaning widened from "vendor operators" to every person.
-- Operator authority is never implied by an Account — it is a
-- catalog.platform_operator_grants row. Tenant access is a business.users
-- principal linked by its platform_user_id VALUE reference (03 §12).
--
-- Emails live in catalog.account_emails (one global uniqueness namespace
-- across primary + recovery addresses), never on this row.
-- password_profile_* is the non-secret shape recorded at set time —
-- select-tenant evaluates a tenant's entry policy against it without the
-- plaintext (it discloses length on a DB breach — accepted, adr/0008).
-- failed_login_attempts/locked_until carry the account-wide SOFT lock
-- only; the per-(account, ip) lockout dimension is counted from
-- catalog.account_auth_events. credentials_changed_at is the credential-state
-- epoch: every credential write (password set/change/reset, completed sign-in
-- email change) bumps it, and the stateless MFA login challenge is rejected
-- when minted before it — authentication-in-progress dies with the retired
-- credential state (CWE-613). totp_secret is the `pdek1.` envelope under
-- the platform DEK (catalog.platform_deks, purpose 'account-mfa').
-- Catalog convention: created_at/updated_at only — no rowversion, no actor
-- FKs, no RLS (platform-global, adr/0007). default_tenant_id is a UX
-- selection preference only — never tenant authorization, never a resolution
-- source. ON DELETE SET NULL effectively only fires in fixture teardown:
-- runtime tenants are tombstoned, never row-deleted.
CREATE TABLE catalog.platform_users (
  id                       uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name             text        NOT NULL,
  password_hash            text,                 -- argon2id (adr/0006); NULL = SSO-only
  password_profile_length  smallint,             -- recorded at set time (non-secret)
  password_profile_classes smallint              -- bitmask lower=1|upper=2|digit=4|special=8
                           CHECK (password_profile_classes IS NULL
                                  OR password_profile_classes BETWEEN 0 AND 15),
  status                   text        NOT NULL
                           CHECK (status IN ('invited', 'active', 'disabled', 'deleted')),
  failed_login_attempts    integer     NOT NULL DEFAULT 0,
  locked_until             timestamptz,          -- account-wide soft lock; null while unlocked
  last_password_change_at  timestamptz,          -- vs SecurityPolicy.max_password_age_days
  credentials_changed_at   timestamptz,          -- credential-state epoch — see header
  mfa_enabled              boolean     NOT NULL DEFAULT false,
  totp_secret              text,                 -- `pdek1.` envelope (platform DEK)
  last_login_at            timestamptz,
  default_tenant_id        uuid        NULL
                           REFERENCES catalog.tenants(id) ON DELETE SET NULL,
                           -- UX selection preference only — see header
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now()
);

-- Partial: rows without a preference never participate in preference scans.
CREATE INDEX platform_users_default_tenant_id_idx
  ON catalog.platform_users (default_tenant_id)
  WHERE default_tenant_id IS NOT NULL;

-- Accounts are erased by tombstone (status='deleted' + credential scrub),
-- so app_runtime keeps the uniform catalog DML set; owner-tier erasure
-- deletes the account-owned children explicitly (03 §11).
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.platform_users TO app_runtime;
