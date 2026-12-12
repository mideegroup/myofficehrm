-- 0056 · target: business · kind: DDL — expand + RLS posture
-- business.workflow_instances — spec modules/leave §7.1
-- WorkflowInstance (P3-T1): the minimal approval core. ONE live
-- approval process per subject — the partial unique
-- `WHERE status='pending'` on (tenant_id, subject_type, subject_id),
-- NOT on the whole row set (§7.1's rule; a completed subject may hold
-- any number of terminal instances).
--
-- `type` is an OPEN registry vocabulary — 'leave.request' now;
-- 'attendance.correction'/'employee.profile-patch'/expenses bind the
-- same row shape later (no CHECK: a new type is a code change, not a
-- contract migration). `subject_type`/`subject_id` bind BY VALUE —
-- polymorphic, NO FK (§14; the IdentityStub.userId precedent —
-- `03` §12's exception class is for independently-owned history only).
-- `workflow_definition_id` stays NULL in Phase 3 — the built-in
-- linear type; the Phase-5 WorkflowDefinition graph backfills it as a
-- data migration, not a shape change (§7.2). `requested_by` is a
-- value ref → users (NULL = system).
--
-- Status derives from the task set (§7.1): pending while any task
-- pending; a rejected task → rejected; all approved → approved;
-- requester/admin cancel → cancelled. The CHECK binds the vocabulary
-- AND the completed_at pairing (a pending instance has no completion
-- instant; a terminal one does).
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
--
-- §6.2 — bounded execution facts, target maximum 32 KiB. This is a size
-- bound only; the trigger/fact projection grammar validates content at
-- mint in the runtime cards.

CREATE TABLE business.workflow_instances (
  tenant_id              uuid NOT NULL,
  id                     uuid NOT NULL DEFAULT gen_random_uuid(),
  type                   text NOT NULL,
  -- value ref → workflow_definitions
  workflow_definition_id uuid,
  -- value ref → workflow_versions
  workflow_version_id    uuid,
  subject_type           text NOT NULL,
  -- polymorphic value ref — NO FK
  subject_id             uuid NOT NULL,
  -- value ref → users; NULL = system
  requested_by           uuid,
  status                 text NOT NULL DEFAULT 'pending',
  -- value ref → workflow_nodes
  current_node_id        uuid,
  context                jsonb NOT NULL DEFAULT '{}'::jsonb,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  completed_at           timestamptz,
  purged_at              timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (status IN ('pending', 'approved', 'rejected', 'completed',
                      'cancelled')),
  CHECK ((status = 'pending') = (completed_at IS NULL)),
  CONSTRAINT workflow_instances_context_size_check
      CHECK (octet_length(context::text) <= 32768),
  CONSTRAINT workflow_instances_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_instances_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_instances_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_instances_requested_by_actor_fkey
    FOREIGN KEY (tenant_id, requested_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX workflow_instances_tenant_subject_idx
  ON business.workflow_instances (tenant_id, subject_type, subject_id);
CREATE INDEX workflow_instances_tenant_version_idx
  ON business.workflow_instances (tenant_id, workflow_version_id);

-- §7.1/§14: ONE live approval process per subject.
CREATE UNIQUE INDEX workflow_instances_one_pending_per_subject_key
  ON business.workflow_instances (tenant_id, subject_type, subject_id)
  WHERE status = 'pending';

ALTER TABLE business.workflow_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.workflow_instances FORCE ROW LEVEL SECURITY;

CREATE POLICY workflow_instances_tenant_isolation ON business.workflow_instances
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §14: status/visibility transitions only — DELETE is never a runtime
-- path (erasure/teardown run owner-tier).
GRANT SELECT, INSERT, UPDATE ON business.workflow_instances TO app_runtime;
REVOKE DELETE ON business.workflow_instances FROM app_runtime;
