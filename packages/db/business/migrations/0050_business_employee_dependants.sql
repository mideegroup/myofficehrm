-- 0050 · target: business · kind: DDL — expand + RLS posture
-- business.employee_dependants — employee-core §6 EmployeeDependent
-- (P2-T8): the dependant row set for benefits/coverage windows —
-- `covers_from`/`covers_to` carry the §6 validity window (both
-- optional; a window that opens must not end before it starts).
-- CASCADE on employee delete — dies with the parent (no §10
-- visibility columns). Not a field group per §6's ruling: the row
-- rides base `employee:read`/`employee:write` even though
-- `date_of_birth` is identity-class PII (grouping dependants into
-- `identity` was considered and left un-amended — `03` §9).
--
-- Consolidated expand-contract decisions folded into this create migration:
-- emergency_contacts.idempotency_key + employee_dependants.idempotency_key
-- — P2-T11 review: `13` §5's `Idempotency-Key` contract covers every
-- row-minting ESS mutation, and the two `me/` rowset creates minted a
-- duplicate on every retry. Same dedupe primitive as the
-- employee_documents column: additive nullable column + partial
-- unique (no key → no constraint). The unique scopes to
-- (tenant, employee, key) — the row's owner is the caller's own
-- linked employee, so a key can only ever collide with the caller's
-- own prior mint, and the replay answers that first row.

CREATE TABLE business.employee_dependants (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL,
  name         text NOT NULL,
  relationship text NOT NULL,
  date_of_birth date NOT NULL,
  covers_from  date,
  covers_to    date,
  idempotency_key text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (covers_to IS NULL OR covers_from IS NULL OR covers_to >= covers_from),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT employee_dependants_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_dependants_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_dependants_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX employee_dependants_tenant_employee_idx
  ON business.employee_dependants (tenant_id, employee_id);

CREATE UNIQUE INDEX employee_dependants_tenant_employee_idempotency_key
  ON business.employee_dependants (tenant_id, employee_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.employee_dependants ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.employee_dependants FORCE ROW LEVEL SECURITY;

CREATE POLICY employee_dependants_tenant_isolation ON business.employee_dependants
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.employee_dependants TO app_runtime;
