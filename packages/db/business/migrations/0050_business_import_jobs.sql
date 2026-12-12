-- 0050 · target: business · kind: DDL — expand + RLS posture
-- business.import_jobs — spec 03 §8 ImportJob (P2-T9, employee-core §7):
-- CSV bulk-import staging. `mapping` is the confirmed column→field
-- binding (`{columns: {csvHeader: field}, sendInvite}`); `summary` is the
-- per-row truth-teller (§7.3 — `{rowsTotal, rowsInserted, rowsUpdated,
-- rowsSkipped, rowErrors: [{row, field?, code, message}]}`, plus the
-- validating phase's dry-run `preview` report). `status` rides the §7
-- state machine `staged | validating | importing | done | failed` —
-- `failed` is reserved for file/infra-level failure; row errors still
-- end `done` (partial commit, never all-or-nothing).
--
-- `file_object_id` RESTRICTs: the import's source bytes are
-- audit-visible forever (the FileObject row is the §5.2 AV-gate record —
-- delete the file row and the import's provenance dies with it).
CREATE TABLE business.import_jobs (
  tenant_id      uuid        NOT NULL,
  id             uuid        NOT NULL DEFAULT gen_random_uuid(),
  type           text        NOT NULL DEFAULT 'employees',
  file_object_id uuid        NOT NULL,
  mapping        jsonb       NOT NULL,
  status         text        NOT NULL DEFAULT 'staged',
  summary        jsonb,
  -- value ref → business.users
  actor_id       uuid        NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (type IN ('employees')),
  CHECK (status IN ('staged', 'validating', 'importing', 'done', 'failed')),
  FOREIGN KEY (tenant_id, file_object_id)
      REFERENCES business.file_objects (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT import_jobs_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT import_jobs_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT import_jobs_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT import_jobs_actor_id_actor_fkey
    FOREIGN KEY (tenant_id, actor_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- §7.4's single-active contract as a DB backstop: at most ONE import
-- per tenant may sit in an active status (staged|validating|importing)
-- at any instant — the service rejects a second stage with 409 and this
-- index is the race-proof floor (partial unique: terminal statuses
-- stack freely).
CREATE UNIQUE INDEX import_jobs_tenant_active_key
  ON business.import_jobs (tenant_id)
  WHERE status IN ('staged', 'validating', 'importing');

ALTER TABLE business.import_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.import_jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY import_jobs_tenant_isolation ON business.import_jobs
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.import_jobs TO app_runtime;
