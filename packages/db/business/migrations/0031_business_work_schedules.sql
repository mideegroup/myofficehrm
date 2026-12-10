-- 0031 · target: business · kind: DDL — expand + RLS posture
-- business.work_schedules — spec 03 §4 WorkSchedule (P2-T5): the
-- named weekly working pattern. `weekly_pattern` is jsonb day→hours
-- (day keys 0–6 or named; non-negative hours — validated at write per
-- §4.4); `hours_per_week` is the declared total — §4.4 makes its
-- equality with the pattern sum a consistency WARNING, not a
-- constraint, so the column carries no CHECK.
CREATE TABLE business.work_schedules (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  weekly_pattern  jsonb NOT NULL,
  hours_per_week  numeric(5,2) NOT NULL,
  timezone        text NOT NULL,
  active          boolean NOT NULL DEFAULT true,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid, -- value ref → users (audit value; nullable for seed/system)
  deleted_at      timestamptz,
  purged_at       timestamptz,
  PRIMARY KEY (tenant_id, id)
);

ALTER TABLE business.work_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.work_schedules FORCE ROW LEVEL SECURITY;

CREATE POLICY work_schedules_tenant_isolation ON business.work_schedules
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.work_schedules TO app_runtime;
