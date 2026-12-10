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
  original_name text NOT NULL, -- display only — never trusted, never a path segment
  mime_declared text,          -- client claim (multipart Content-Type) — untrusted
  mime_detected text,          -- sniffed truth — governs serveability
  size_bytes    bigint NOT NULL,
  status        text NOT NULL DEFAULT 'uploaded',
  quarantined_at timestamptz,
  uploaded_by   uuid,          -- value ref → business.users (audit value)
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, storage_key),
  CHECK (status IN ('uploaded', 'scanning', 'clean', 'quarantined')),
  CHECK (size_bytes >= 0)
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
