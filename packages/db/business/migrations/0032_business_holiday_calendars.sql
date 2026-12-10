-- 0032 · target: business · kind: DDL — expand + RLS posture
-- business.holiday_calendars — spec 03 §4 HolidayCalendar (P2-T5):
-- the named calendar a tenant points employees at (country + optional
-- region for statutory calendars). Entries live in `business.holidays`
-- (business.holidays) — lifecycle entities in their own right (§10), which is why
-- their FK back here is RESTRICT, not cascade.
CREATE TABLE business.holiday_calendars (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  name       text NOT NULL,
  country    text NOT NULL,
  region     text,
  active     boolean NOT NULL DEFAULT true,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid, -- value ref → users (audit value; nullable for seed/system)
  deleted_at timestamptz,
  purged_at  timestamptz,
  PRIMARY KEY (tenant_id, id)
);

ALTER TABLE business.holiday_calendars ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.holiday_calendars FORCE ROW LEVEL SECURITY;

CREATE POLICY holiday_calendars_tenant_isolation ON business.holiday_calendars
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.holiday_calendars TO app_runtime;
