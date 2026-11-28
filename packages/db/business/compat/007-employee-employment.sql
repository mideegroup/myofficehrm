-- vN−1 query surface — the P2-T6 employee create pair + read shapes:
-- the employee row, its employment (one ACTIVE per employee), the
-- address upsert, and the list/detail reads the repos issue.
INSERT INTO business.employees
  (tenant_id, employee_number, user_id, legal_entity_id,
   first_name, last_name, work_email, status)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   'COMPAT-1', NULL,
   (SELECT id FROM business.legal_entities
     WHERE code_normalized = 'COMPAT'),
   'Compat', 'Probe', 'compat-employee@compat.invalid', 'active');

INSERT INTO business.employments
  (tenant_id, employee_id, legal_entity_id, employee_number,
   employment_type, start_date, status, job_title)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   (SELECT id FROM business.legal_entities
     WHERE code_normalized = 'COMPAT'),
   'COMPAT-1', 'permanent', '2025-01-01', 'active',
   'Compat Probe Role');

INSERT INTO business.addresses
  (tenant_id, employee_id, type, line1, city, country)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   'home', '1 Compat Lane', 'Compatville', 'LK')
ON CONFLICT (tenant_id, employee_id, type) DO NOTHING;

SELECT id, employee_number, user_id, legal_entity_id, first_name,
       middle_name, last_name, preferred_name, work_email,
       personal_email, phone, date_of_birth, status, department_id,
       position_id, location_id, manager_id, work_schedule_id,
       holiday_calendar_id, created_at, updated_at, created_by,
       deleted_at, purged_at
  FROM business.employees
 WHERE deleted_at IS NULL
 ORDER BY employee_number_normalized;

SELECT id, employee_id, legal_entity_id, employee_number,
       employment_type, employment_basis, start_date, end_date,
       probation_end_date, confirmation_date, status, job_title,
       department_id, position_id, grade_id, cost_center_id,
       location_id, manager_id, created_at, updated_at
  FROM business.employments
 ORDER BY start_date;
