-- 0058 · target: business · kind: DDL — expand + RLS posture
-- business.bank_accounts — spec 03 §5 BankAccount + employee-core §2.3
-- (P2-T10): payout accounts whose credential columns ride the P2-T4
-- DEK envelope. §9 assigns the `financial` field group:
--   • `account_number` + `routing_code` hold `dek1.` ciphertext
--     envelopes (TenantDekService, AAD-bound to the column name) —
--     plaintext exists only inside the service boundary.
--   • `account_number_last4` is the DECIDED masked-read projection
--     (P2-T10): the §8.3 self cell is `read:masked`, so the masked
--     shape needs something displayable WITHOUT decrypting — the last
--     ≤4 characters of the plaintext, written alongside the envelope.
--     Display-class data by design (the same last-4 convention bank
--     statements print); it is not a credential.
--   • at most one `is_primary` per employee — the emergency_contacts
--     partial-unique precedent; promote/demote lands in one tx and a
--     raced double-primary floors to 409 (23505 → domain error).
-- `routing_code` is nullable — IBAN-class accounts carry no separate
-- routing code. `bank_name`/`currency_code` are display attributes,
-- nullable per §10's per-entity stance.
-- `employee_id` CASCADE — §10's valueless-child precedent (the
-- account's PII dies with the parent). Mutable row: GRANT
-- SELECT,INSERT,UPDATE,DELETE (edits/renewals are normal ops).
CREATE TABLE business.bank_accounts (
  tenant_id             uuid NOT NULL,
  id                    uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id           uuid NOT NULL,
  account_holder        text NOT NULL,
  -- dek1. envelope (§9 encrypted)
  account_number        text NOT NULL,
  -- masked-read projection (P2-T10)
  account_number_last4  text NOT NULL,
  -- dek1. envelope (§9 encrypted)
  routing_code          text,
  bank_name             text,
  currency_code         char(3),
  is_primary            boolean NOT NULL DEFAULT false,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (char_length(account_number_last4) BETWEEN 1 AND 4),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT bank_accounts_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT bank_accounts_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT bank_accounts_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE UNIQUE INDEX bank_accounts_one_primary_key
  ON business.bank_accounts (tenant_id, employee_id)
  WHERE is_primary;
CREATE INDEX bank_accounts_tenant_employee_idx
  ON business.bank_accounts (tenant_id, employee_id);

ALTER TABLE business.bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.bank_accounts FORCE ROW LEVEL SECURITY;

CREATE POLICY bank_accounts_tenant_isolation ON business.bank_accounts
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.bank_accounts TO app_runtime;
