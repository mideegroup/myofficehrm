-- 0060 · target: business · kind: DDL — expand
-- emergency_contacts.idempotency_key + employee_dependants.idempotency_key
-- — P2-T11 review: `13` §5's `Idempotency-Key` contract covers every
-- row-minting ESS mutation, and the two `me/` rowset creates minted a
-- duplicate on every retry. Same dedupe primitive as 0059's
-- employee_documents column: additive nullable column + partial
-- unique (no key → no constraint). The unique scopes to
-- (tenant, employee, key) — the row's owner is the caller's own
-- linked employee, so a key can only ever collide with the caller's
-- own prior mint, and the replay answers that first row.
ALTER TABLE business.emergency_contacts
  ADD COLUMN idempotency_key text;
ALTER TABLE business.employee_dependants
  ADD COLUMN idempotency_key text;

CREATE UNIQUE INDEX emergency_contacts_tenant_employee_idempotency_key
  ON business.emergency_contacts (tenant_id, employee_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX employee_dependants_tenant_employee_idempotency_key
  ON business.employee_dependants (tenant_id, employee_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
