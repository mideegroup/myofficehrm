-- 0090 · target: business · kind: DDL — expand + RLS posture
-- business.report_executions — workflow-reporting §14.1: the durable async
-- CSV execution row. Interactive table queries deliberately do not mint rows;
-- CSV needs inspection/idempotency/cancellation. The partial idempotency
-- unique gives first-mint replay semantics, and the partial running unique is
-- the database backstop for the §14.2 one-running-export-per-tenant governor.
-- `file_object_id` RESTRICTs because artifact retirement is explicit: the
-- purge first clears the execution linkage, then removes the FileObject row
-- and storage bytes. Execution metadata itself is retained.
CREATE TABLE business.report_executions (
  tenant_id             uuid NOT NULL,
  id                    uuid NOT NULL DEFAULT gen_random_uuid(),
  report_definition_id  uuid NOT NULL,
  report_version        integer NOT NULL,
  -- value ref → users
  requested_by          uuid,
  format                text NOT NULL DEFAULT 'csv',
  status                text NOT NULL DEFAULT 'queued',
  row_count             bigint,
  byte_size             bigint,
  file_object_id        uuid,
  error_code            text,
  error_message         text,
  idempotency_key       text,
  started_at            timestamptz,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  completed_at          timestamptz,
  purged_at             timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (report_version > 0),
  CHECK (format IN ('csv')),
  CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
  CHECK (row_count IS NULL OR row_count >= 0),
  CHECK (byte_size IS NULL OR byte_size >= 0),
  FOREIGN KEY (tenant_id, report_definition_id)
      REFERENCES business.report_definitions (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, file_object_id)
      REFERENCES business.file_objects (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT report_executions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT report_executions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT report_executions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT report_executions_requested_by_actor_fkey
    FOREIGN KEY (tenant_id, requested_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- First-mint replay: only key-bearing rows compete (the employee_documents
-- precedent); a replay reads the row already minted under the key.
CREATE UNIQUE INDEX report_executions_tenant_idempotency_key
  ON business.report_executions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- §14.2's one-running-CSV-per-tenant concurrency backstop. Queued rows are
-- unconstrained; the runner claims them FIFO by (created_at,id).
CREATE UNIQUE INDEX report_executions_one_running_per_tenant
  ON business.report_executions (tenant_id)
  WHERE status = 'running';

CREATE INDEX report_executions_tenant_status_fifo_idx
  ON business.report_executions (tenant_id, status, created_at, id);

CREATE INDEX report_executions_tenant_file_object_idx
  ON business.report_executions (tenant_id, file_object_id);

-- Artifact expiry is evaluated from the completed execution + live linkage;
-- the generated artifact expires seven days after completion (§14.1).
CREATE INDEX report_executions_artifact_expiry_idx
  ON business.report_executions (tenant_id, completed_at)
  WHERE file_object_id IS NOT NULL;

ALTER TABLE business.report_executions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.report_executions FORCE ROW LEVEL SECURITY;

CREATE POLICY report_executions_tenant_isolation
  ON business.report_executions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Runtime execution history moves queued→running→terminal through UPDATE, but
-- is never runtime-deleted: erasure/purge behavior is owner-tier or artifact
-- retirement that clears the linkage. DELETE is deliberately absent — and the
-- REVOKE is load-bearing, not redundant: the bootstrap safety net grants
-- app_runtime all four DML privileges on business tables by default, so the
-- three-privilege GRANT alone leaves DELETE standing and the drift audit
-- (policy-coverage.json names exactly SELECT/INSERT/UPDATE) trips.
GRANT SELECT, INSERT, UPDATE ON business.report_executions TO app_runtime;
REVOKE DELETE ON business.report_executions FROM app_runtime;

