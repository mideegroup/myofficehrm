-- 0033 · target: business · kind: DDL — expand + RLS posture
-- business.holidays — spec 03 §4 Holiday (P2-T5): one entry on a
-- HolidayCalendar — `date` is a business calendar date (03 §10
-- date-column convention), `type` is a tenant-meaningful label
-- (public/company/regional…). Ruled a §10 lifecycle ENTITY, not a
-- cascade child — holidays feed leave/attendance/payroll/compliance
-- calcs — so the calendar FK is ON DELETE RESTRICT like every
-- org-internal FK, and the row carries the full lifecycle set
-- (`active`/`deleted_at`/`purged_at`). A date may legitimately hold
-- several entries across types, so no (calendar, date) unique is
-- imposed.
CREATE TABLE business.holidays (
  tenant_id   uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  calendar_id uuid NOT NULL,
  date        date NOT NULL,
  name        text NOT NULL,
  type        text NOT NULL,
  active      boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, calendar_id)
      REFERENCES business.holiday_calendars (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT holidays_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT holidays_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT holidays_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX holidays_tenant_calendar_idx
  ON business.holidays (tenant_id, calendar_id);

ALTER TABLE business.holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.holidays FORCE ROW LEVEL SECURITY;

CREATE POLICY holidays_tenant_isolation ON business.holidays
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.holidays TO app_runtime;
