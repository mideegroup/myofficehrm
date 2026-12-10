-- vN−1 query surface — the Phase-3 workflow runtime shapes (leave.md
-- §7.1) exactly as the previous release writes them. the consolidated workflow runtime shape adds pinned
-- version/node linkage, SLA/manual-task fields, bounded context, and the
-- additive `completed` status; every added column must stay nullable or
-- defaulted so these old INSERT/UPDATE/SELECT shapes keep working.
INSERT INTO business.workflow_instances
  (tenant_id, type, workflow_definition_id, subject_type, subject_id,
   requested_by, created_by)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   'leave.request', NULL, 'leaveRequest',
   '11111111-1111-4111-8111-111111111111',
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'),
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'));

INSERT INTO business.workflow_tasks
  (tenant_id, workflow_instance_id, sequence, kind, assignee_employee_id,
   created_by)
VALUES
  (nullif(current_setting('app.current_tenant_id', true), '')::uuid,
   (SELECT id FROM business.workflow_instances
     WHERE subject_id = '11111111-1111-4111-8111-111111111111'),
   1, 'approval',
   (SELECT id FROM business.employees
     WHERE employee_number_normalized = 'COMPAT-1'),
   (SELECT id FROM business.users
     WHERE normalized_email = 'compat-probe@compat.invalid'));

SELECT id, type, workflow_definition_id, subject_type, subject_id,
       requested_by, status, created_at, updated_at, completed_at,
       created_by, deleted_at, purged_at
  FROM business.workflow_instances
 ORDER BY created_at;

SELECT id, workflow_instance_id, sequence, kind, assignee_employee_id,
       status, decided_by, decided_at, comment, decision_idempotency_key,
       created_at, updated_at, created_by, deleted_at, purged_at
  FROM business.workflow_tasks
 ORDER BY workflow_instance_id, sequence;

UPDATE business.workflow_tasks
   SET status = 'approved', decided_by =
         (SELECT id FROM business.users
           WHERE normalized_email = 'compat-probe@compat.invalid'),
       decided_at = now(), comment = 'compat approval',
       decision_idempotency_key = 'compat-decision-1', updated_at = now()
 WHERE workflow_instance_id =
   (SELECT id FROM business.workflow_instances
     WHERE subject_id = '11111111-1111-4111-8111-111111111111')
   AND sequence = 1;

UPDATE business.workflow_instances
   SET status = 'approved', completed_at = now(), updated_at = now()
 WHERE subject_id = '11111111-1111-4111-8111-111111111111';
