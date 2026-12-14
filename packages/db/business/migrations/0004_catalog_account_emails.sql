-- 0004 · target: catalog · kind: DDL — expand
-- catalog.account_emails — spec 03 §2 AccountEmail (adr/0008): an
-- Account's primary + optional recovery address. normalized_email is
-- UNIQUE GLOBALLY — one namespace across both kinds, so an address can
-- never be one account's primary and another account's recovery (reset
-- ambiguity / takeover vector). UNIQUE (platform_user_id, kind): exactly
-- one primary, at most one recovery. Sign-in and password reset use an
-- address only once verified_at is set.
CREATE TABLE catalog.account_emails (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid        NOT NULL
                   REFERENCES catalog.platform_users (id)
                   ON DELETE RESTRICT,
  email            text        NOT NULL, -- display form
  normalized_email text        NOT NULL, -- lower(trim(email))
  kind             text        NOT NULL
                   CHECK (kind IN ('primary', 'recovery')),
  verified_at      timestamptz,          -- null until verified
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_emails_normalized_email_key UNIQUE (normalized_email),
  CONSTRAINT account_emails_platform_user_id_kind_key UNIQUE (platform_user_id, kind)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.account_emails TO app_runtime;
