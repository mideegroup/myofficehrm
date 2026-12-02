-- 0099 · target: business · kind: DDL — expand (rolling-compatible)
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
ALTER TABLE business.workflow_instances
  ADD COLUMN workflow_version_id uuid,
  ADD COLUMN current_node_id uuid,
  ADD COLUMN context jsonb NOT NULL DEFAULT '{}'::jsonb;

-- §6.2 — bounded execution facts, target maximum 32 KiB. This is a size
-- bound only; the trigger/fact projection grammar validates content at
-- mint in the runtime cards.
ALTER TABLE business.workflow_instances
  ADD CONSTRAINT workflow_instances_context_size_check
  CHECK (octet_length(context::text) <= 32768);

ALTER TABLE business.workflow_instances
  DROP CONSTRAINT workflow_instances_status_check;
ALTER TABLE business.workflow_instances
  ADD CONSTRAINT workflow_instances_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'completed',
                    'cancelled'));

CREATE INDEX workflow_instances_tenant_version_idx
  ON business.workflow_instances (tenant_id, workflow_version_id);

ALTER TABLE business.workflow_tasks
  ADD COLUMN workflow_node_id uuid,
  ADD COLUMN title text,
  ADD COLUMN instructions text,
  ADD COLUMN due_at timestamptz,
  ADD COLUMN reminder_due_at timestamptz,
  ADD COLUMN timeout_due_at timestamptz,
  ADD COLUMN reminded_at timestamptz,
  ADD COLUMN timed_out_at timestamptz,
  ADD COLUMN escalated_at timestamptz,
  ADD COLUMN escalation_target text,
  ADD COLUMN escalated_to_employee_id uuid, -- value ref → employees
  ADD COLUMN completed_by uuid, -- value ref → users; NULL = system
  ADD COLUMN completed_at timestamptz;

ALTER TABLE business.workflow_tasks
  DROP CONSTRAINT workflow_tasks_status_check;
ALTER TABLE business.workflow_tasks
  ADD CONSTRAINT workflow_tasks_status_check
  CHECK (status IN ('pending', 'approved', 'rejected', 'completed',
                    'skipped', 'cancelled'));

ALTER TABLE business.workflow_tasks
  ADD CONSTRAINT workflow_tasks_completed_check
  CHECK ((status = 'completed') = (completed_at IS NOT NULL));

ALTER TABLE business.workflow_tasks
  ADD CONSTRAINT workflow_tasks_escalation_target_check
  CHECK (escalation_target IS NULL OR
         escalation_target IN ('next-approver', 'delegation'));

CREATE INDEX workflow_tasks_tenant_node_idx
  ON business.workflow_tasks (tenant_id, workflow_node_id);
CREATE INDEX workflow_tasks_tenant_reminder_due_idx
  ON business.workflow_tasks (tenant_id, reminder_due_at)
  WHERE status = 'pending' AND reminder_due_at IS NOT NULL;
CREATE INDEX workflow_tasks_tenant_timeout_due_idx
  ON business.workflow_tasks (tenant_id, timeout_due_at)
  WHERE status = 'pending' AND timeout_due_at IS NOT NULL;
