-- 0053 · target: business · kind: DDL — expand + RLS posture
-- business.tax_identifiers — spec 03 §5 TaxIdentifier + employee-core
-- §2.3 (P2-T10): government/tax identifiers. §9 assigns the `identity`
-- field group — `value` is its ONLY encrypted column (the `dek1.`
-- envelope; AAD-bound); `country`/`type` stay plaintext — the unique
-- key and reporting need them readable (do not over-encrypt).
--   • UNIQUE (tenant_id, employee_id, country, type) — one identifier
--     of a kind per employee; a raced re-insert floors to 409.
--   • `expiry_date` nullable — many identifiers never expire.
-- `employee_id` CASCADE — §10's valueless-child precedent. Mutable
-- row (renewals/edit/removal are normal ops): GRANT the full DML set.
CREATE TABLE business.tax_identifiers (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id uuid NOT NULL,
  country     text NOT NULL,
  type        text NOT NULL,
  -- dek1. envelope (§9 encrypted)
  value       text NOT NULL,
  expiry_date date,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employee_id, country, type),
  CHECK (type IN ('nationalId', 'taxId', 'passport', 'workPermit')),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT tax_identifiers_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT tax_identifiers_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT tax_identifiers_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX tax_identifiers_tenant_employee_idx
  ON business.tax_identifiers (tenant_id, employee_id);

ALTER TABLE business.tax_identifiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.tax_identifiers FORCE ROW LEVEL SECURITY;

CREATE POLICY tax_identifiers_tenant_isolation ON business.tax_identifiers
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.tax_identifiers TO app_runtime;
