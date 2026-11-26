-- 0038 · target: business · kind: DDL — expand + RLS posture
-- business.addresses — spec 03 §5 Address (P2-T6): employee PII, the
-- whole table is `identity` field group (03 §9 — every read/write is
-- scoped + audited, never column-encrypted). One row per
-- (tenant_id, employee_id, type) — employee-core §2.2: a second row of
-- the same type REPLACES via update, never appends.
-- ON DELETE CASCADE: the address is a dependent child with no
-- standalone business value (§10's cascade reservation) — a
-- hard-deleted employee's PII goes with the row.
CREATE TABLE business.addresses (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL,
  type         text NOT NULL,
  line1        text NOT NULL,
  line2        text,
  city         text,
  state        text,
  postal_code  text,
  country      text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employee_id, type),
  CHECK (type IN ('home', 'mailing', 'work')),
  FOREIGN KEY (tenant_id, employee_id)
    REFERENCES business.employees (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX addresses_tenant_employee_idx
  ON business.addresses (tenant_id, employee_id);

ALTER TABLE business.addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.addresses FORCE ROW LEVEL SECURITY;

CREATE POLICY addresses_tenant_isolation ON business.addresses
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.addresses TO app_runtime;
