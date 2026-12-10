-- 0012 · target: business · kind: DDL — expand + RLS posture
-- business.user_tokens — spec 03 §3 UserToken: invitation, password-
-- reset and email-verification tokens share ONE shape (merged
-- deliberately: identical structure → one table, one policy). Backs
-- User.status='invited'. raw token never stored — tokenHash only.
CREATE TABLE business.user_tokens (
  tenant_id   uuid        NOT NULL,
  id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id     uuid,                        -- nullable: an invite may
                                           -- precede the User row
  email       text,                        -- invite targeting
  employee_id uuid,                        -- invite targeting — VALUE
                                           -- REFERENCE only (Employee
                                           -- lands with the org schema)
  type        text        NOT NULL
              CHECK (type IN ('invite', 'passwordReset', 'emailVerify')),
  token_hash  text        NOT NULL,        -- hashed at rest
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,                 -- null until used
  invited_by  uuid,                        -- invite only — VALUE
                                           -- REFERENCE to a User id
  accepted_at timestamptz,                 -- invite only
  status      text        NOT NULL
              CHECK (status IN ('pending', 'used', 'revoked', 'expired')),
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES business.users (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX user_tokens_tenant_user_idx
  ON business.user_tokens (tenant_id, user_id);

ALTER TABLE business.user_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.user_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY user_tokens_tenant_isolation ON business.user_tokens
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.user_tokens TO app_runtime;
