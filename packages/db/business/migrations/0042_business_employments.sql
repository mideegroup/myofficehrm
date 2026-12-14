-- 0042 · target: business · kind: DDL — expand + RLS posture
-- business.employments — spec 03 §5 Employment + employee-core §2.1
-- (P2-T6): one row per employment PERIOD ([start_date, end_date)
-- half-open, end_date NULL = open-ended). §2.1 invariants:
--   • employee_number uniqueness compares the NORMALIZED form
--     (upper + trim) and binds forever — a number once bound is
--     permanently retired for other persons; a rehired same person
--     gets a NEW number on the new row (never the old one).
--   • exactly ONE active employment per employee — the partial unique
--     on (tenant_id, employee_id) WHERE status='active' is the
--     structural backstop; the service pre-checks under the row lock
--     so the loser surfaces 422, not a raw constraint name.
--   • `status` ∈ active | future | ended ([DECIDED] §2.1): future while
--     start_date is ahead, ended once end_date lands.
-- All refs ON DELETE RESTRICT — an employment is business history, so
-- a referenced employment blocks employee hard-delete at the FK too.
CREATE TABLE business.employments (
  tenant_id               uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id             uuid NOT NULL,
  legal_entity_id         uuid NOT NULL,
  employee_number         text NOT NULL,
  employee_number_normalized text GENERATED ALWAYS AS (upper(btrim(employee_number))) STORED,
  employment_type         text,
  employment_basis        text,
  start_date              date NOT NULL,
  end_date                date,
  probation_end_date      date,
  confirmation_date       date,
  status                  text NOT NULL DEFAULT 'active',
  job_title               text,
  department_id           uuid,
  position_id             uuid,
  grade_id                uuid,
  cost_center_id          uuid,
  location_id             uuid,
  manager_id              uuid,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employee_number_normalized),
  CHECK (status IN ('active', 'future', 'ended')),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, legal_entity_id)
      REFERENCES business.legal_entities (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, department_id)
      REFERENCES business.departments (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, position_id)
      REFERENCES business.positions (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, grade_id)
      REFERENCES business.grades (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, cost_center_id)
      REFERENCES business.cost_centers (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, location_id)
      REFERENCES business.locations (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, manager_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employments_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employments_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employments_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- One ACTIVE employment per employee (§2.1) — the structural backstop
-- for the write-path guard; a `future` row legally coexists.
CREATE UNIQUE INDEX employments_one_active_per_employee_key
  ON business.employments (tenant_id, employee_id)
  WHERE status = 'active';
CREATE INDEX employments_tenant_employee_idx
  ON business.employments (tenant_id, employee_id);
CREATE INDEX employments_tenant_department_idx
  ON business.employments (tenant_id, department_id);
CREATE INDEX employments_tenant_position_idx
  ON business.employments (tenant_id, position_id);
CREATE INDEX employments_tenant_grade_idx
  ON business.employments (tenant_id, grade_id);
CREATE INDEX employments_tenant_cost_center_idx
  ON business.employments (tenant_id, cost_center_id);
CREATE INDEX employments_tenant_location_idx
  ON business.employments (tenant_id, location_id);
CREATE INDEX employments_tenant_manager_idx
  ON business.employments (tenant_id, manager_id);
CREATE INDEX employments_tenant_legal_entity_idx
  ON business.employments (tenant_id, legal_entity_id);

ALTER TABLE business.employments ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.employments FORCE ROW LEVEL SECURITY;

CREATE POLICY employments_tenant_isolation ON business.employments
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.employments TO app_runtime;
