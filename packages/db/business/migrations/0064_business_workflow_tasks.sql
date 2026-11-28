-- 0064 · target: business · kind: DDL — expand + RLS posture
-- business.workflow_tasks — spec modules/leave §7.1 WorkflowTask
-- (P3-T1): the minted approval step. Phase 3 mints EXACTLY ONE task
-- per instance (`sequence=1, kind='approval'` — §7.2); the shape
-- carries the ordering for the Phase-5 chains (the (instance,
-- sequence) unique keeps it honest). `kind` is an open vocabulary —
-- 'approval' now; Phase-5 adds update-field/create-task/notification
-- node kinds (§7.2 — no CHECK).
--
-- `workflow_instance_id` → composite CASCADE (§14 — tasks die with
-- their instance). `assignee_employee_id` is a VALUE ref → employees,
-- deliberately NOT an FK: §14's posture table doesn't enumerate it,
-- and a dangling assignee resolves to no live employee — the §7.3
-- parked state that NULL already models (the task parks, visible to
-- `leave:approve` holders whose scope covers the request's employee).
-- Subject erasure releases it via `subjectRelease` — a manager's
-- erasure parks their pending work rather than deleting the
-- requester's approval history.
--
-- `decided_by` records the REAL deciding user (a delegate decision
-- keeps the actual actor — §7.3); `comment` is REQUIRED on reject
-- (the CHECK binds the decided-state invariant). `skipped`/`cancelled`
-- carry no decision stamp. `decision_idempotency_key` is the
-- F-LEAVE-3 replay seam — partial unique (the employee_documents
-- 0059 precedent): a replayed decision returns the recorded outcome;
-- NULL-keyed decisions never compete.
CREATE TABLE business.workflow_tasks (
  tenant_id                 uuid NOT NULL,
  id                        uuid NOT NULL DEFAULT gen_random_uuid(),
  workflow_instance_id      uuid NOT NULL,
  sequence                  integer NOT NULL,
  kind                      text NOT NULL,
  assignee_employee_id      uuid, -- value ref → employees; NULL = parked (§7.3)
  status                    text NOT NULL DEFAULT 'pending',
  decided_by                uuid, -- value ref → users — the real actor
  decided_at                timestamptz,
  comment                   text,
  decision_idempotency_key  text,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  created_by                uuid, -- value ref → users
  deleted_at                timestamptz,
  purged_at                 timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, workflow_instance_id, sequence),
  CHECK (status IN ('pending', 'approved', 'rejected', 'skipped',
                    'cancelled')),
  CHECK (sequence > 0),
  CHECK (status NOT IN ('approved', 'rejected') OR decided_at IS NOT NULL),
  CHECK (status <> 'rejected' OR comment IS NOT NULL),
  FOREIGN KEY (tenant_id, workflow_instance_id)
    REFERENCES business.workflow_instances (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX workflow_tasks_tenant_instance_idx
  ON business.workflow_tasks (tenant_id, workflow_instance_id);
CREATE INDEX workflow_tasks_tenant_assignee_idx
  ON business.workflow_tasks (tenant_id, assignee_employee_id);

-- F-LEAVE-3 (§6.1, the 0059 precedent): only key-bearing decisions
-- compete — the partial unique is the dedupe primitive.
CREATE UNIQUE INDEX workflow_tasks_tenant_decision_idempotency_key
  ON business.workflow_tasks (tenant_id, decision_idempotency_key)
  WHERE decision_idempotency_key IS NOT NULL;

ALTER TABLE business.workflow_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.workflow_tasks FORCE ROW LEVEL SECURITY;

CREATE POLICY workflow_tasks_tenant_isolation ON business.workflow_tasks
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §14: decision/status transitions only — DELETE is never a runtime
-- path (tasks die with their instance, owner-tier).
GRANT SELECT, INSERT, UPDATE ON business.workflow_tasks TO app_runtime;
REVOKE DELETE ON business.workflow_tasks FROM app_runtime;
