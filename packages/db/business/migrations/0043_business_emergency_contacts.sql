-- 0043 · target: business · kind: DDL — expand + RLS posture
-- business.emergency_contacts — employee-core §6 EmergencyContact
-- (P2-T8): employee-parented child (CASCADE — dies with the parent,
-- no §10 columns). The single-primary invariant is a PARTIAL UNIQUE
-- INDEX per §6's own rule ("prefer the index over a tx-enforced
-- swap") — at most one `is_primary` row per (tenant_id, employee_id).
-- Not a field group: contact data rides base employee:read/
-- employee:write (§6's recorded ruling — the fields are personal data
-- but the row isn't in `identity`; a §9 amendment would be needed to
-- group it and none was ruled).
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

CREATE TABLE business.emergency_contacts (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL,
  name         text NOT NULL,
  relationship text NOT NULL,
  phone        text NOT NULL,
  alt_phone    text,
  email        text,
  is_primary   boolean NOT NULL DEFAULT false,
  idempotency_key text,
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
  CONSTRAINT emergency_contacts_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT emergency_contacts_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT emergency_contacts_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX emergency_contacts_tenant_employee_idx
  ON business.emergency_contacts (tenant_id, employee_id);

CREATE UNIQUE INDEX emergency_contacts_one_primary_key
  ON business.emergency_contacts (tenant_id, employee_id)
  WHERE is_primary;

CREATE UNIQUE INDEX emergency_contacts_tenant_employee_idempotency_key
  ON business.emergency_contacts (tenant_id, employee_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.emergency_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.emergency_contacts FORCE ROW LEVEL SECURITY;

CREATE POLICY emergency_contacts_tenant_isolation ON business.emergency_contacts
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.emergency_contacts TO app_runtime;
