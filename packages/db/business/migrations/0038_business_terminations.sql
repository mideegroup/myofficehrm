-- 0038 · target: business · kind: DDL — expand + RLS posture
-- business.terminations — spec 03 §5 Termination (P2-T6): the
-- structured end-of-employment record, PER-EMPLOYMENT (not
-- per-employee) — written by resignation/termination lifecycle events
-- (§3.2); drives payroll final settlement + offboarding. One row per
-- employment (UNIQUE on employment_id): a rehire writes a new
-- Employment and any later separation terminates THAT row.
-- `termination_date` (the formal end — the Employment interval's
-- end_date) and `last_working_date` MAY differ (garden-leave class,
-- §3.2). `actor_id`/`workflow_instance_id` are value refs (workflow
-- routing lands Phase 3+ — canon comment stands).
CREATE TABLE business.terminations (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  employment_id        uuid NOT NULL,
  termination_date     date NOT NULL,
  last_working_date    date NOT NULL,
  reason_code          text NOT NULL,
  reason               text,
  notice_period_days   integer,
  -- value ref → users (who performed it)
  actor_id             uuid,
  -- value ref → WorkflowInstance (Phase 3+)
  workflow_instance_id uuid,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employment_id),
  FOREIGN KEY (tenant_id, employment_id)
      REFERENCES business.employments (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT terminations_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT terminations_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT terminations_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT terminations_actor_id_actor_fkey
    FOREIGN KEY (tenant_id, actor_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.terminations ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.terminations FORCE ROW LEVEL SECURITY;

CREATE POLICY terminations_tenant_isolation ON business.terminations
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.terminations TO app_runtime;
