-- 0019 · target: business · kind: DDL — expand + RLS posture
-- business.user_tokens — spec 03 §3 UserToken (invite only — adr/0008):
-- the tenant-side invitation token backing User.status='invited'.
-- Password-reset, email-verify and email-change tokens moved to the
-- catalog Account (catalog.account_tokens). Possession of the token
-- proves control of the invited address: acceptance links (or creates)
-- the Account and records it in accepted_platform_user_id — a VALUE
-- reference to the catalog Account (03 §12, no cross-domain FK). raw
-- token never stored — tokenHash only.
CREATE TABLE business.user_tokens (
  tenant_id   uuid        NOT NULL,
  id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  -- the invited principal
  user_id     uuid,
  -- invite targeting
  email       text,
  -- invite targeting — VALUE
  -- REFERENCE only (Employee
  -- lands with the org schema)
  employee_id uuid,
  type        text        NOT NULL
                CHECK (type IN ('invite')),
  -- hashed at rest
  token_hash  text        NOT NULL,
  expires_at  timestamptz NOT NULL,
  -- the inviting principal
  -- (composite actor FK)
  invited_by  uuid,
  status      text        NOT NULL
                CHECK (status IN ('pending', 'used', 'revoked', 'expired')),
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  -- null until used
  used_at     timestamptz,
  -- null until accepted
  accepted_at timestamptz,
  -- VALUE ref → the catalog
  -- Account that accepted
  accepted_platform_user_id uuid,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, token_hash),
  FOREIGN KEY (tenant_id, user_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT user_tokens_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT user_tokens_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT user_tokens_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT user_tokens_invited_by_actor_fkey
    FOREIGN KEY (tenant_id, invited_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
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
