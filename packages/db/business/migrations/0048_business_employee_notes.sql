-- 0048 · target: business · kind: DDL — expand + RLS posture
-- business.employee_notes — employee-core §6 EmployeeNote (P2-T8):
-- the `notes` field-group entity — the body IS the restricted field,
-- so every read/write of this table is scoped + audited (`03` §9's
-- restricted-group posture; `notebody` is already an audit-redaction
-- deny-key). `author_id` is a composite actor FK → business.users
-- (adr/0009 — the principal that recorded the note; principals are
-- never hard-deleted at runtime, so attribution never dangles).
-- ON DELETE CASCADE: employee-parented, valueless without the parent
-- (the `addresses` precedent — NO §10 visibility columns; it dies
-- with the employee).
CREATE TABLE business.employee_notes (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL,
  author_id    uuid NOT NULL,
  body         text NOT NULL,
  pinned       boolean NOT NULL DEFAULT false,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT employee_notes_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_notes_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_notes_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_notes_author_id_actor_fkey
    FOREIGN KEY (tenant_id, author_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX employee_notes_tenant_employee_idx
  ON business.employee_notes (tenant_id, employee_id);

ALTER TABLE business.employee_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.employee_notes FORCE ROW LEVEL SECURITY;

CREATE POLICY employee_notes_tenant_isolation ON business.employee_notes
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.employee_notes TO app_runtime;
