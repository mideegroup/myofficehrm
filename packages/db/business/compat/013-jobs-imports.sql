-- vN−1 query surface — the P2-T9 job runner + §7 CSV staging +
-- delegations/scope_groups reads.
INSERT INTO business.scheduled_jobs
  (tenant_id, type, payload, run_at)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   'compat.probe', '{"compat":true}', now());

SELECT id, type, run_at, cron_expr, payload, status, attempts,
       locked_at, last_run_at, last_error, created_at
  FROM business.scheduled_jobs
 ORDER BY created_at;

UPDATE business.scheduled_jobs
   SET status = 'cancelled'
 WHERE type = 'compat.probe'
   AND status = 'pending';

INSERT INTO business.import_jobs
  (tenant_id, file_object_id, mapping, actor_id, status)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.file_objects
     WHERE original_name = 'compat-probe.pdf'),
   '{"employee_number":"employee_number"}'::jsonb,
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'), 'staged');

SELECT id, type, file_object_id, mapping, status, summary, actor_id,
       created_at, updated_at
  FROM business.import_jobs
 ORDER BY created_at;

UPDATE business.import_jobs
   SET status = 'failed'
 WHERE actor_id = (SELECT id FROM business.users
                     WHERE normalized_email = 'compat-probe@compat.invalid')
   AND status = 'staged';

SELECT id, delegator_id, delegate_id, scope, from_date, to_date,
       actor_id, revoked_at, created_at
  FROM business.delegations
 ORDER BY created_at;

SELECT id, name, name_normalized, description, active, created_by,
       created_at, updated_at, deleted_at, purged_at
  FROM business.scope_groups
 WHERE deleted_at IS NULL
 ORDER BY name_normalized;

SELECT id, scope_group_id, department_id, location_id, created_at
  FROM business.scope_group_members
 ORDER BY created_at;
