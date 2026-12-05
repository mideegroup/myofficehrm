-- 0105 · target: business · kind: DDL — expand
-- business.report_definitions idempotency — workflow-reporting §15.1 rides
-- the 02 §10 convention exactly as §9.2 did for workflow (0101): row-minting
-- definition creates/revisions carry Idempotency-Key. The immutable draft
-- version row is the minted row, so it stores the key + normalized payload
-- fingerprint. Additive nullable columns plus a tenant-scoped partial
-- unique; existing rows simply have no receipt.
ALTER TABLE business.report_definitions
  ADD COLUMN idempotency_key text,
  ADD COLUMN idempotency_fingerprint text;

CREATE UNIQUE INDEX report_definitions_tenant_idempotency_key
  ON business.report_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
