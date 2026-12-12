-- vN−1 query surface — the §6 employee-owned row set pre-idempotency_key shape:
-- emergency_contacts + employee_dependants INSERTs (idempotency_key did
-- not exist — the rowset consolidation carries it for the `me/` ESS create dedupe), the
-- `me/` reads, notes, and the catalog-backed skills/qualifications rows.
INSERT INTO business.emergency_contacts
  (tenant_id, employee_id, name, relationship, phone, is_primary)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   'Compat Probe', 'spouse', '+0000000000', true);

INSERT INTO business.employee_dependants
  (tenant_id, employee_id, name, relationship, date_of_birth)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   'Compat Probe Jr', 'child', '2020-01-01');

SELECT id, employee_id, name, relationship, phone, alt_phone, email,
       is_primary, created_at, updated_at
  FROM business.emergency_contacts
 ORDER BY created_at;

SELECT id, employee_id, name, relationship, date_of_birth,
       covers_from, covers_to, created_at, updated_at
  FROM business.employee_dependants
 ORDER BY created_at;

INSERT INTO business.employee_notes
  (tenant_id, employee_id, author_id, body)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'), 'compat probe note');

SELECT id, employee_id, author_id, body, pinned, created_at, updated_at
  FROM business.employee_notes
 ORDER BY created_at;

SELECT id, name, name_normalized, category, is_default, active,
       created_at, updated_at, created_by, deleted_at, purged_at
  FROM business.skills
 WHERE deleted_at IS NULL
 ORDER BY name_normalized;

SELECT id, name, name_normalized, is_default, active,
       created_at, updated_at, created_by, deleted_at, purged_at
  FROM business.qualification_types
 WHERE deleted_at IS NULL
 ORDER BY name_normalized;

SELECT id, employee_id, skill_id, level, created_at, updated_at
  FROM business.employee_skills
 ORDER BY created_at;

SELECT id, employee_id, qualification_type_id, title, institution,
       field, completed_at, expiry_date, attachment_file_object_id,
       created_at, updated_at
  FROM business.employee_qualifications
 ORDER BY created_at;
