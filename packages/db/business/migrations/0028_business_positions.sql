-- 0028 · target: business · kind: DDL — expand + RLS posture
-- business.positions — spec 03 §4 Position (P2-T5): the job slot
-- (title/code) optionally bound to a Department + Grade. `code`
-- carries NO unique — §§4.1–4.3 name the normalized-code constraint
-- for LegalEntity/Department/CostCenter/Location only; position codes
-- are department-scoped (the same code legitimately recurs across
-- depts) so a tenant-wide unique would be a false constraint.
CREATE TABLE business.positions (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  title         text NOT NULL,
  code          text NOT NULL,
  department_id uuid,
  grade_id      uuid,
  active        boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at     timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, department_id)
      REFERENCES business.departments (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, grade_id)
      REFERENCES business.grades (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT positions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT positions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT positions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX positions_tenant_department_idx
  ON business.positions (tenant_id, department_id);
CREATE INDEX positions_tenant_grade_idx
  ON business.positions (tenant_id, grade_id);

ALTER TABLE business.positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.positions FORCE ROW LEVEL SECURITY;

CREATE POLICY positions_tenant_isolation ON business.positions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.positions TO app_runtime;
