-- 0041 · target: business · kind: DDL — expand + RLS posture
-- business.employee_documents — spec 03 §5 EmployeeDocument (P2-T7,
-- employee-core §5.2): the document-of-record that owns a FileObject
-- 1:1 for this domain (`UNIQUE (tenant_id, file_object_id)` — a file
-- backs at most one document row; hard delete can retire doc → file →
-- bytes in a clean order).
--
-- §10's two-layer record model binds here — the recorded binding lands
-- its columns with THIS card: `deleted_at`/`purged_at`/`created_by`
-- (the visibility layer — administrative truth) while the pipeline
-- state stays on `file_objects.status` (domain truth — archive/purge/
-- restore NEVER write it; a suspended-scan document stays suspended
-- behind the archive). `employee_submittable` is NOT a column: it is
-- per-documentType vocabulary (employee-core §5.2), carried by the
-- code-level DOCUMENT_TYPES map — a denormalized column would only
-- drift against the vocab.
--
-- `document_type` is the starter vocabulary (contract · idCopy · visa
-- · certification · policy · other) — plain text against a CHECK now;
-- tenant-extensible via the Phase-4 config layer later. `sensitive`
-- puts the row inside the `documents` field group (03 §9) — scoped
-- permission + download audit — and excludes it from own-record ESS
-- reads (employee-core §8.3). `expiry_date` feeds `document.expiring`
-- notifications (06 §4 — the P2-T9 sweep emits the outbox event).
--
-- Consolidated expand-contract decisions folded into this create migration:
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

CREATE TABLE business.employee_documents (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id     uuid NOT NULL,
  file_object_id  uuid NOT NULL,
  document_type   text NOT NULL,
  issuing_country text,
  expiry_date     date,
  sensitive       boolean NOT NULL DEFAULT false,
  idempotency_key text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at       timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, file_object_id),
  CHECK (document_type IN ('contract', 'idCopy', 'visa',
                             'certification', 'policy', 'other')),
  -- §10 FK posture: lifecycle entities RESTRICT — the doc anchors its
    -- employee AND its file (a file never outlives its document row).
    FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, file_object_id)
      REFERENCES business.file_objects (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_documents_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_documents_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_documents_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX employee_documents_tenant_employee_idx
  ON business.employee_documents (tenant_id, employee_id);

CREATE UNIQUE INDEX employee_documents_tenant_idempotency_key
  ON business.employee_documents (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.employee_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.employee_documents FORCE ROW LEVEL SECURITY;

CREATE POLICY employee_documents_tenant_isolation ON business.employee_documents
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.employee_documents TO app_runtime;
