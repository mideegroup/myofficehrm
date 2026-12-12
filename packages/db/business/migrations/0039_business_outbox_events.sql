-- 0039 · target: business · kind: DDL — expand + RLS posture
-- business.outbox_events — spec 03 §8 OutboxEvent (00 D14, P2-T6): the
-- transactional outbox. Written in the SAME transaction as the state
-- change it announces; an in-process dispatcher drains it now (queue
-- transport later — the row is the seam so the swap is internal).
-- `dispatched_at` NULL = undelivered; `attempts`/`last_error` carry the
-- dispatcher's retry state. Payloads are self-describing (F14): every
-- event carries tenant_id + actorId + the ids consumers need so a
-- consumer never re-queries for context.
CREATE TABLE business.outbox_events (
  tenant_id     uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  type          text NOT NULL,
  payload       jsonb NOT NULL,
  occurred_at   timestamptz NOT NULL,
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  dispatched_at timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT outbox_events_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT outbox_events_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT outbox_events_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- The dispatcher's work set: undispatched rows in occurred order.
CREATE INDEX outbox_events_tenant_pending_idx
  ON business.outbox_events (tenant_id, occurred_at)
  WHERE dispatched_at IS NULL;

ALTER TABLE business.outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.outbox_events FORCE ROW LEVEL SECURITY;

CREATE POLICY outbox_events_tenant_isolation ON business.outbox_events
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.outbox_events TO app_runtime;
