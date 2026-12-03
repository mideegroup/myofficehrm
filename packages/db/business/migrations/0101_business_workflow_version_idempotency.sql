-- 0101 · target: business · kind: DDL — expand
-- business.workflow_versions idempotency — workflow-reporting §9.2 rides
-- the 02 §10 convention: row-minting definition creates/revisions carry
-- Idempotency-Key. The immutable draft version row is the minted row, so
-- it stores the key + normalized payload fingerprint exactly like the
-- Phase-4 composite definitions (0089). Additive nullable columns plus a
-- tenant-scoped partial unique; existing rows simply have no receipt.
ALTER TABLE business.workflow_versions
  ADD COLUMN idempotency_key text,
  ADD COLUMN idempotency_fingerprint text;

CREATE UNIQUE INDEX workflow_versions_tenant_idempotency_key
  ON business.workflow_versions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
