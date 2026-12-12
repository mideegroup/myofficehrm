-- 0057 · target: business · kind: DDL — expand + RLS posture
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
-- idempotency precedent): a replayed decision returns the recorded outcome;
-- NULL-keyed decisions never compete.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- workflow-reporting §6/F-WR-2/F-WR-4 — the Phase-3 runtime rows expand
-- ADDITIVELY for the pinned-graph engine. Every column is nullable except
-- `context`, which is defaulted to the empty execution-fact object; N−1
-- binaries keep their exact INSERT/UPDATE surface on the shared schema
-- (`14` §3). Definition/version/node linkage stays a VALUE REF in this
-- card: backfill convergence and then composite-FK/nullability tightening
-- are the later contract window (§7 step 5), so no runtime FK lands here.
-- Subject references likewise remain value refs by the Phase-3 precedent.
--
-- Status widening is expand-only: legacy pending/approved/rejected/
-- cancelled rows remain valid and the additive `completed` terminal state
-- covers non-approval graph completion. The instance completed_at pairing
-- CHECK already treats every non-pending status as terminal and needs no
-- shape change. Task `completed` gains its own exact completed_at pairing;
-- approval decisions continue to use decided_*, never completed_*.

CREATE TABLE business.workflow_tasks (
  tenant_id                 uuid NOT NULL,
  id                        uuid NOT NULL DEFAULT gen_random_uuid(),
  workflow_instance_id      uuid NOT NULL,
  -- value ref → workflow_nodes
  workflow_node_id            uuid,
  sequence                  integer NOT NULL,
  kind                      text NOT NULL,
  title                       text,
  instructions                text,
  -- value ref → employees; NULL = parked (§7.3)
  assignee_employee_id      uuid,
  status                    text NOT NULL DEFAULT 'pending',
  due_at                      timestamptz,
  reminder_due_at             timestamptz,
  timeout_due_at              timestamptz,
  reminded_at                 timestamptz,
  timed_out_at                timestamptz,
  escalated_at                timestamptz,
  escalation_target           text,
  -- value ref → employees
  escalated_to_employee_id    uuid,
  -- actor FK → users — the real actor
  decided_by                uuid,
  decided_at                timestamptz,
  comment                   text,
  -- actor FK → users; NULL = system
  completed_by                uuid,
  decision_idempotency_key  text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  completed_at                timestamptz,
  purged_at                 timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, workflow_instance_id, sequence),
  CHECK (status IN ('pending', 'approved', 'rejected', 'completed',
                      'skipped', 'cancelled')),
  CHECK (sequence > 0),
  CHECK (status NOT IN ('approved', 'rejected') OR decided_at IS NOT NULL),
  CHECK (status <> 'rejected' OR comment IS NOT NULL),
  CONSTRAINT workflow_tasks_completed_check
      CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
  CONSTRAINT workflow_tasks_escalation_target_check
      CHECK (escalation_target IS NULL OR
             escalation_target IN ('next-approver', 'delegation')),
  FOREIGN KEY (tenant_id, workflow_instance_id)
      REFERENCES business.workflow_instances (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT workflow_tasks_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_tasks_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_tasks_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_tasks_decided_by_actor_fkey
    FOREIGN KEY (tenant_id, decided_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_tasks_completed_by_actor_fkey
    FOREIGN KEY (tenant_id, completed_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX workflow_tasks_tenant_instance_idx
  ON business.workflow_tasks (tenant_id, workflow_instance_id);
CREATE INDEX workflow_tasks_tenant_assignee_idx
  ON business.workflow_tasks (tenant_id, assignee_employee_id);
CREATE INDEX workflow_tasks_tenant_node_idx
  ON business.workflow_tasks (tenant_id, workflow_node_id);
CREATE INDEX workflow_tasks_tenant_reminder_due_idx
  ON business.workflow_tasks (tenant_id, reminder_due_at)
  WHERE status = 'pending' AND reminder_due_at IS NOT NULL;
CREATE INDEX workflow_tasks_tenant_timeout_due_idx
  ON business.workflow_tasks (tenant_id, timeout_due_at)
  WHERE status = 'pending' AND timeout_due_at IS NOT NULL;

-- F-LEAVE-3 (§6.1, the employee_documents idempotency precedent): only key-bearing decisions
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
