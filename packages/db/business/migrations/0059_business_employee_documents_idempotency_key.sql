-- 0059 · target: business · kind: DDL — expand
-- business.employee_documents.idempotency_key — P2-T11's ESS upload
-- premise: spec 13 §5 mandates `Idempotency-Key` on mutations —
-- `POST /bff/v1/documents` is Phase-2's row-minting ESS mutation, and
-- a double-submit must not double-upload: the replay resolves to the
-- FIRST mint (the document row + its FileObject), never a sibling.
-- Additive nullable column; only key-bearing requests compete, so a
-- partial unique index is the dedupe primitive (no key → no
-- constraint, pre-key rows never violate). Tenant-prefixed like every
-- shared-schema unique (one tenant's key never collides with
-- another's).
ALTER TABLE business.employee_documents
  ADD COLUMN idempotency_key text;

CREATE UNIQUE INDEX employee_documents_tenant_idempotency_key
  ON business.employee_documents (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
