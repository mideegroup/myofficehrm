-- 0063 · target: business · kind: DDL — expand + RLS posture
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
CREATE TABLE business.workflow_instances (
  tenant_id              uuid NOT NULL,
  id                     uuid NOT NULL DEFAULT gen_random_uuid(),
  type                   text NOT NULL,
  workflow_definition_id uuid, -- NULL: built-in linear (Phase-5 backfills)
  subject_type           text NOT NULL,
  subject_id             uuid NOT NULL, -- polymorphic value ref — NO FK
  requested_by           uuid, -- value ref → users; NULL = system
  status                 text NOT NULL DEFAULT 'pending',
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  completed_at           timestamptz,
  created_by             uuid, -- value ref → users
  deleted_at             timestamptz,
  purged_at              timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  CHECK ((status = 'pending') = (completed_at IS NULL))
);

CREATE INDEX workflow_instances_tenant_subject_idx
  ON business.workflow_instances (tenant_id, subject_type, subject_id);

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
