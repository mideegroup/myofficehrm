-- 0026 · target: business · kind: DDL — expand + RLS posture
-- business.departments — spec 03 §4 Department (P2-T5): the dept
-- forest (§4.2 — multiple roots legal; acyclic ancestry; entity-
-- consistent ancestry enforced at write time). `code` uniqueness is
-- normalized like legal_entities (§4.2's decided rule) and holds
-- across ALL rows — no state predicate, so archived/purged rows keep
-- reserving their codes (§10 code-reservation). `manager_id`
-- is a value ref — Employee lands with P2-T6 (spec 03 §12 forward-ref
-- convention, same as user_tokens.employee_id). Lifecycle columns are
-- §10's four-state model: `deleted_at` marks Archived,
-- `purged_at` the retention-terminal Purged state.
CREATE TABLE business.departments (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  legal_entity_id      uuid,
  name                 text NOT NULL,
  code                 text NOT NULL,
  code_normalized      text GENERATED ALWAYS AS (upper(btrim(code))) STORED,
  parent_department_id uuid,
  manager_id           uuid, -- value ref → Employee (lands P2-T6)
  active               boolean NOT NULL DEFAULT true,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid, -- value ref → users (audit value; nullable for seed/system)
  deleted_at           timestamptz,
  purged_at            timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code_normalized),
  FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES business.legal_entities (tenant_id, id)
    ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, parent_department_id)
    REFERENCES business.departments (tenant_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX departments_tenant_parent_idx
  ON business.departments (tenant_id, parent_department_id);
CREATE INDEX departments_tenant_legal_entity_idx
  ON business.departments (tenant_id, legal_entity_id);

ALTER TABLE business.departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.departments FORCE ROW LEVEL SECURITY;

CREATE POLICY departments_tenant_isolation ON business.departments
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.departments TO app_runtime;
