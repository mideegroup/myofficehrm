-- vN−1 query surface — Phase-2 org structure (P2-T5): the entity create
-- + lookup reads repository code issues via withTenant(). Parents land
-- here so the employee/probe files below can resolve their FKs.
INSERT INTO business.legal_entities
  (tenant_id, name, code, country, currency_code, timezone)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   'Compat Probe Entity', 'COMPAT', 'LK', 'LKR', 'Asia/Colombo');

SELECT id, name, code, code_normalized, business_registration_number,
       tax_number, logo_file_object_id, country, currency_code,
       timezone, parent_entity_id, active, created_at, updated_at,
       created_by, deleted_at, purged_at
  FROM business.legal_entities
 WHERE deleted_at IS NULL
 ORDER BY code_normalized;

SELECT id, name, code, code_normalized, legal_entity_id,
       parent_department_id, manager_id, active, created_at, updated_at,
       created_by, deleted_at, purged_at
  FROM business.departments
 WHERE deleted_at IS NULL
 ORDER BY code_normalized;

SELECT id, title, code, department_id, grade_id, active, created_at,
       updated_at, created_by, deleted_at, purged_at
  FROM business.positions
 WHERE deleted_at IS NULL
 ORDER BY code;

SELECT id, name, rank, active, created_at, updated_at, created_by,
       deleted_at, purged_at
  FROM business.grades
 WHERE deleted_at IS NULL
 ORDER BY rank;

SELECT id, code, code_normalized, name, legal_entity_id, active,
       created_at, updated_at, created_by, deleted_at, purged_at
  FROM business.cost_centers
 WHERE deleted_at IS NULL
 ORDER BY code_normalized;

SELECT id, name, code, code_normalized, country, timezone, address,
       active, created_at, updated_at, created_by, deleted_at, purged_at
  FROM business.locations
 WHERE deleted_at IS NULL
 ORDER BY code_normalized;

SELECT id, name, weekly_pattern, hours_per_week, timezone, active,
       created_at, updated_at, created_by, deleted_at, purged_at
  FROM business.work_schedules
 WHERE deleted_at IS NULL
 ORDER BY name;

SELECT id, name, country, region, active, created_at, updated_at,
       created_by, deleted_at, purged_at
  FROM business.holiday_calendars
 WHERE deleted_at IS NULL
 ORDER BY name;

SELECT id, calendar_id, date, name, type, active,
       created_at, updated_at, created_by, deleted_at, purged_at
  FROM business.holidays
 WHERE deleted_at IS NULL
 ORDER BY date;
