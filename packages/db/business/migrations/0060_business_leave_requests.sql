-- 0060 · target: business · kind: DDL — expand + RLS posture
-- business.leave_requests — spec modules/leave §6.1/§8.1 LeaveRequest
-- (P3-T1): the domain entity. `status` IS the domain state
-- (draft|submitted|approved|rejected|cancelled — §8.1's state
-- machine; `active` deliberately absent per §14). Terminal states
-- are immutable history — a change = cancel + a NEW request (the
-- §8.1 log-is-the-truth posture).
--
-- `unit` is the type's denormalized mirror (§2.2 — MUST equal the
-- type's unit at write; VALIDATION_FAILED on mismatch). `amount` is
-- the F-LEAVE-2 materialized charge numeric(10,2): computed while
-- `draft`, FROZEN at `submitted` — the charge basis never re-derives
-- under a schedule/calendar edit between submit and decide (the
-- frozen amount IS what `pending`/`taken` move). NULL until the
-- first computation — a draft may pre-date §5.2 resolution.
--
-- Shape CHECKs encode §5.1: a day request may halve the edge days
-- (`start_half`/`end_half`) and carries NULL `hours`; an hour
-- request is single-date with `hours` set and halves NULL.
-- `reason` is required non-empty AT SUBMIT (§6.1 — an app gate;
-- NULL legal on drafts). `decided_by`/`decided_at` are the decision
-- stamp — value ref → users.
--
-- FK postures (§14): employee → composite CASCADE (valueless-without-
-- parent child); leave_type → RESTRICT; `workflow_instance_id` →
-- composite RESTRICT (the `03` §12 exception class — same-schema,
-- independently-owned history; NULL while draft — a draft carries no
-- approval process); `attachment_file_object_id` → RESTRICT (the
-- existence-check precedent — §11's link, not a serve).
--
-- `idempotency_key` is the F-LEAVE-3 replay seam — partial unique
-- (tenant_id, idempotency_key), the employee_documents idempotency
-- precedent: a same-key replay returns the first mint; a foreign-key
-- reuse → 409 LEAVE_IDEMPOTENCY_CONFLICT; NULL-keyed requests never
-- compete.
CREATE TABLE business.leave_requests (
  tenant_id                  uuid NOT NULL,
  id                         uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id                uuid NOT NULL,
  leave_type_id              uuid NOT NULL,
  start_date                 date NOT NULL,
  end_date                   date NOT NULL,
  start_half                 boolean,
  end_half                   boolean,
  unit                       text NOT NULL DEFAULT 'day',
  hours                      numeric(10,2),
  amount                     numeric(10,2),
  -- required non-empty AT SUBMIT — app gate
  reason                     text,
  attachment_file_object_id  uuid,
  status                     text NOT NULL DEFAULT 'draft',
  workflow_instance_id       uuid,
  -- value ref → users
  decided_by                 uuid,
  decided_at                 timestamptz,
  idempotency_key            text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at                  timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (status IN ('draft', 'submitted', 'approved', 'rejected',
                      'cancelled')),
  CHECK (unit IN ('day', 'hour')),
  CHECK (end_date >= start_date),
  CHECK ((unit = 'day' AND hours IS NULL)
           OR (unit = 'hour' AND hours IS NOT NULL AND hours > 0
               AND start_date = end_date
               AND start_half IS NULL AND end_half IS NULL)),
  CHECK (amount IS NULL OR amount >= 0),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, leave_type_id)
      REFERENCES business.leave_types (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, attachment_file_object_id)
      REFERENCES business.file_objects (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workflow_instance_id)
      REFERENCES business.workflow_instances (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_requests_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_requests_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_requests_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_requests_decided_by_actor_fkey
    FOREIGN KEY (tenant_id, decided_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX leave_requests_tenant_employee_idx
  ON business.leave_requests (tenant_id, employee_id);
CREATE INDEX leave_requests_tenant_type_idx
  ON business.leave_requests (tenant_id, leave_type_id);
-- The instance→request inbound lookup: the approval inbox's core join
-- ("the request this instance approves") + the erasure delete's
-- NOT-EXISTS guard both hit this column.
CREATE INDEX leave_requests_tenant_workflow_instance_idx
  ON business.leave_requests (tenant_id, workflow_instance_id);

-- F-LEAVE-3 (§6.1, the employee_documents idempotency precedent): only key-bearing requests
-- compete — the partial unique is the dedupe primitive.
CREATE UNIQUE INDEX leave_requests_tenant_idempotency_key
  ON business.leave_requests (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.leave_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY leave_requests_tenant_isolation ON business.leave_requests
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §14: status/visibility transitions only — DELETE is never a runtime
-- path (`cancelled` is the terminal vocabulary; erasure/teardown run
-- owner-tier).
GRANT SELECT, INSERT, UPDATE ON business.leave_requests TO app_runtime;
REVOKE DELETE ON business.leave_requests FROM app_runtime;
