-- 0007 · target: catalog · kind: DDL — expand
-- catalog.mfa_recovery_codes — spec 03 §2 MfaRecoveryCode (adr/0008):
-- the Account's one-time MFA recovery codes, hashed at rest (sha256;
-- the plaintext is shown once at enrollment). used_at marks consumption.
--
-- Narrowed grant: app_runtime holds SELECT, INSERT, DELETE (re-enrollment
-- replaces the whole set) plus column-level UPDATE (used_at) for the
-- single-use consume — never a table-level UPDATE that could rewrite a
-- code hash. policy-coverage.json grantExceptions records the set.
CREATE TABLE catalog.mfa_recovery_codes (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid        NOT NULL
                   REFERENCES catalog.platform_users (id)
                   ON DELETE RESTRICT,
  code_hash        text        NOT NULL, -- sha256; raw never stored
  used_at          timestamptz,          -- null until consumed
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX mfa_recovery_codes_platform_user_id_idx
  ON catalog.mfa_recovery_codes (platform_user_id);

GRANT SELECT, INSERT, DELETE ON catalog.mfa_recovery_codes TO app_runtime;
REVOKE UPDATE ON catalog.mfa_recovery_codes FROM app_runtime;
GRANT UPDATE (used_at) ON catalog.mfa_recovery_codes TO app_runtime;
