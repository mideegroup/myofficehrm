-- 0011 · target: business · kind: DDL — expand + RLS posture
-- business.password_history — spec 03 §3 PasswordHistory: implements
-- PasswordPolicy.historyCount — the outgoing hash is appended on change
-- or reset; the last N are checked on reuse.
CREATE TABLE business.password_history (
  tenant_id     uuid        NOT NULL,
  id            uuid        NOT NULL DEFAULT gen_random_uuid(),
  user_id       uuid        NOT NULL,
  password_hash text        NOT NULL,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id)
    REFERENCES business.users (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX password_history_tenant_user_idx
  ON business.password_history (tenant_id, user_id);

ALTER TABLE business.password_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.password_history FORCE ROW LEVEL SECURITY;

CREATE POLICY password_history_tenant_isolation ON business.password_history
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.password_history TO app_runtime;
