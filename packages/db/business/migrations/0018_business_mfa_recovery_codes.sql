-- 0018 · target: business · kind: DDL — expand + RLS posture
-- business.mfa_recovery_codes — spec 03 §3 MfaRecoveryCode: 07 §1
-- requires MFA for privileged roles; without recovery codes the only
-- path back in is platform lockout.
CREATE TABLE business.mfa_recovery_codes (
  tenant_id  uuid        NOT NULL,
  id         uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id    uuid        NOT NULL,
  code_hash  text        NOT NULL,         -- hashed at rest; raw code
                                           -- never stored
  used_at    timestamptz,                  -- null until consumed
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES business.users (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX mfa_recovery_codes_tenant_user_idx
  ON business.mfa_recovery_codes (tenant_id, user_id);

ALTER TABLE business.mfa_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.mfa_recovery_codes FORCE ROW LEVEL SECURITY;

CREATE POLICY mfa_recovery_codes_tenant_isolation ON business.mfa_recovery_codes
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.mfa_recovery_codes TO app_runtime;
