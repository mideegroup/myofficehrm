-- 0040 · target: business · kind: DDL — expand + RLS posture
-- business.file_objects — spec 03 §8 FileObject (P2-T7): the byte-side
-- record of the upload → scan → serve pipeline (07 §5 file security).
--
-- `storage_key` is GENERATED server-side (uuid — never derived from
-- `original_name`, which is display-only untrusted input: 07 §5's
-- "originalName never trusted" rule and employee-core §5.1's
-- traversal kill — no path segment derives from the client filename).
-- `mime_declared` is the client's claim, `mime_detected` the sniffed
-- truth — DETECTED governs: a declared/detected disagreement rejects
-- the upload (employee-core §5.1 [DECIDED]).
--
-- `status` is the pipeline state machine —
--   uploaded → scanning → clean | quarantined
-- and bytes are served ONLY from `clean`. A `scanning` row is the
-- fail-queued state (scanner unreachable at upload: never `clean`,
-- never served — the issuance path re-drives the scan lazily).
-- `quarantined` keeps the row audit-visible per §5.2's DECIDED
-- disposition; the 30-day quarantine-purge sweep is P2-T9's
-- (07 §8's first concrete retention rule — recorded, not built here).
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.file_objects.quarantined_at — P2-T9's quarantine-purge sweep
-- premise: §5.2/`07` §8 hard-purges quarantined STORAGE OBJECTS after 30
-- days, and "for >30 days" needs the quarantine's own timestamp — the
-- row's `created_at` predates the verdict by definition (a file
-- uploaded 60 days ago and quarantined yesterday must not purge).
-- Additive nullable column; pre-existing quarantined rows backfill to
-- `created_at` — the conservative bound (over-retains, never
-- under-retains) since their verdict time is unrecorded.

CREATE TABLE business.file_objects (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  storage_key   uuid NOT NULL DEFAULT gen_random_uuid(),
  bucket        text NOT NULL,
  -- display only — never trusted, never a path segment
  original_name text NOT NULL,
  -- client claim (multipart Content-Type) — untrusted
  mime_declared text,
  -- sniffed truth — governs serveability
  mime_detected text,
  size_bytes    bigint NOT NULL,
  status        text NOT NULL DEFAULT 'uploaded',
  quarantined_at timestamptz,
  -- value ref → business.users (audit value)
  uploaded_by   uuid,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, storage_key),
  CHECK (status IN ('uploaded', 'scanning', 'clean', 'quarantined')),
  CHECK (size_bytes >= 0),
  CONSTRAINT file_objects_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT file_objects_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT file_objects_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT file_objects_uploaded_by_actor_fkey
    FOREIGN KEY (tenant_id, uploaded_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- The retention sweep's work set (P2-T9): quarantined rows by age; and
-- the lazy-rescan read ("how many files sit scanning").
CREATE INDEX file_objects_tenant_status_idx
  ON business.file_objects (tenant_id, status);

-- The sweep's work set: quarantined rows by quarantine age.
CREATE INDEX file_objects_tenant_quarantined_idx
  ON business.file_objects (tenant_id, quarantined_at)
  WHERE status = 'quarantined';

ALTER TABLE business.file_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.file_objects FORCE ROW LEVEL SECURITY;

CREATE POLICY file_objects_tenant_isolation ON business.file_objects
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.file_objects TO app_runtime;
