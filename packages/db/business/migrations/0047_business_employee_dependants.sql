-- 0047 · target: business · kind: DDL — expand + RLS posture
-- business.employee_dependants — employee-core §6 EmployeeDependent
-- (P2-T8): the dependant row set for benefits/coverage windows —
-- `covers_from`/`covers_to` carry the §6 validity window (both
-- optional; a window that opens must not end before it starts).
-- CASCADE on employee delete — dies with the parent (no §10
-- visibility columns). Not a field group per §6's ruling: the row
-- rides base `employee:read`/`employee:write` even though
-- `date_of_birth` is identity-class PII (grouping dependants into
-- `identity` was considered and left un-amended — `03` §9).
CREATE TABLE business.employee_dependants (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL,
  name         text NOT NULL,
  relationship text NOT NULL,
  date_of_birth date NOT NULL,
  covers_from  date,
  covers_to    date,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CHECK (covers_to IS NULL OR covers_from IS NULL OR covers_to >= covers_from),
  FOREIGN KEY (tenant_id, employee_id)
    REFERENCES business.employees (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX employee_dependants_tenant_employee_idx
  ON business.employee_dependants (tenant_id, employee_id);

ALTER TABLE business.employee_dependants ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.employee_dependants FORCE ROW LEVEL SECURITY;

CREATE POLICY employee_dependants_tenant_isolation ON business.employee_dependants
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.employee_dependants TO app_runtime;
