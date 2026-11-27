-- 0054 · target: business · kind: DDL — expand
-- business.file_objects.quarantined_at — P2-T9's quarantine-purge sweep
-- premise: §5.2/`07` §8 hard-purges quarantined STORAGE OBJECTS after 30
-- days, and "for >30 days" needs the quarantine's own timestamp — the
-- row's `created_at` predates the verdict by definition (a file
-- uploaded 60 days ago and quarantined yesterday must not purge).
-- Additive nullable column; pre-existing quarantined rows backfill to
-- `created_at` — the conservative bound (over-retains, never
-- under-retains) since their verdict time is unrecorded.
ALTER TABLE business.file_objects
  ADD COLUMN quarantined_at timestamptz;

UPDATE business.file_objects
   SET quarantined_at = created_at
 WHERE status = 'quarantined';

-- The sweep's work set: quarantined rows by quarantine age.
CREATE INDEX file_objects_tenant_quarantined_idx
  ON business.file_objects (tenant_id, quarantined_at)
  WHERE status = 'quarantined';
