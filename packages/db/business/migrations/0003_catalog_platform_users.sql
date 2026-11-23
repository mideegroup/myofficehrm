-- 0003 · target: catalog · kind: DDL — expand
-- catalog.platform_users — spec 03 §2 PlatformUser: vendor operator
-- accounts, NEVER tenant users. Separate auth domain with its own audit
-- trail. Field shape mirrors business.users (§3) minus tenant_id.
CREATE TABLE catalog.platform_users (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  email                   text        NOT NULL, -- display form
  normalized_email        text        NOT NULL,
  email_verified_at       timestamptz,          -- null until verified
  password_hash           text        NOT NULL,
  display_name            text        NOT NULL,
  status                  text        NOT NULL
                          CHECK (status IN ('invited', 'active', 'disabled')),
  failed_login_attempts   integer     NOT NULL DEFAULT 0,
  locked_until            timestamptz,          -- null while unlocked
  last_password_change_at timestamptz,
  mfa_enabled             boolean     NOT NULL DEFAULT false,
  totp_secret             text,                 -- encrypted at rest (spec 03 §9)
  last_login_at           timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (normalized_email) -- platform-global, not tenant-scoped
);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.platform_users TO app_runtime;
