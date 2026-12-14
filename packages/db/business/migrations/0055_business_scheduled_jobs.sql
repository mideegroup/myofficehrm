-- 0055 · target: business · kind: DDL — expand + RLS posture
-- business.scheduled_jobs — spec 03 §8 ScheduledJob (P2-T9, adr/0007
-- cond 11): the tenant-scoped job queue — the first background-job
-- surface, so the table IS the runner contract every later consumer
-- (retention, notifications, premium modules) rides.
--
-- `payload` carries the job's only tenant pointer (cond 11 — the
-- runner re-establishes `withTenant(payload.tenant_id)` before ANY
-- data access). `run_at` schedules one-shot work; `cron_expr` records
-- the recurring intent per spec §8's `runAt / cronExpr` pair — Phase-2
-- recurrence is interval-driven (`payload.intervalSeconds` recomputes
-- `run_at` after each run; a real cron parser lands when a consumer
-- needs wall-clock schedules — recorded, not silent).
--
-- Runner bookkeeping (`attempts`/`locked_at`/`last_error`) mirrors the
-- outbox_events discipline: claim marks status='running' + locked_at;
-- a stale `locked_at` reclaims to pending (the heartbeat seam — the
-- claim tx never spans the handler, so a lost runner is recovered,
-- never a stuck row); a handler throw attempts+1's with backoff until
-- `attempts` reaches the runner's cap → 'failed' + last_error.
CREATE TABLE business.scheduled_jobs (
  tenant_id   uuid        NOT NULL,
  id          uuid        NOT NULL DEFAULT gen_random_uuid(),
  type        text        NOT NULL,
  run_at      timestamptz,
  cron_expr   text,
  payload     jsonb       NOT NULL,
  status      text        NOT NULL DEFAULT 'pending',
  attempts    integer     NOT NULL DEFAULT 0,
  locked_at   timestamptz,
  last_run_at timestamptz,
  last_error  text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (status IN ('pending', 'running', 'done', 'failed', 'cancelled')),
  CONSTRAINT scheduled_jobs_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT scheduled_jobs_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT scheduled_jobs_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- The claim set: due pending rows in schedule order. The runner claims
-- FOR UPDATE SKIP LOCKED inside the tenant tx — a second api replica's
-- concurrent claim is safe by construction (skipped rows, never
-- double-runs).
CREATE INDEX scheduled_jobs_tenant_pending_idx
  ON business.scheduled_jobs (tenant_id, run_at)
  WHERE status = 'pending';

ALTER TABLE business.scheduled_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.scheduled_jobs FORCE ROW LEVEL SECURITY;

CREATE POLICY scheduled_jobs_tenant_isolation ON business.scheduled_jobs
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.scheduled_jobs TO app_runtime;
