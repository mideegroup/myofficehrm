-- 0021 · target: business · kind: DDL — expand + RLS posture
-- business.password_policies — spec 03 §3 PasswordPolicy: THE tenant-
-- level policy enforced by the auth module (07 §1) — a singleton per
-- tenant (UNIQUE (tenant_id)); a second row would be ambiguous config.
CREATE TABLE business.password_policies (
  tenant_id                uuid        NOT NULL,
  id                       uuid        NOT NULL DEFAULT gen_random_uuid(),
  min_length               integer     NOT NULL,
  require_uppercase        boolean     NOT NULL,
  require_lowercase        boolean     NOT NULL,
  require_digit            boolean     NOT NULL,
  require_special          boolean     NOT NULL,
  expiry_days              integer     NOT NULL,
  history_count            integer     NOT NULL,
  lockout_attempts         integer     NOT NULL,
  lockout_duration_minutes integer     NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id),
  CONSTRAINT password_policies_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT password_policies_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT password_policies_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.password_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.password_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY password_policies_tenant_isolation ON business.password_policies
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.password_policies TO app_runtime;
