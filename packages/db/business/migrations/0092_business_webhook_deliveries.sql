-- 0092 · target: business · kind: DDL — expand + RLS posture
-- business.webhook_deliveries — workflow-reporting §16.1: one delivery row
-- per (subscription, outbox event) fan-out. The unique is the hard idempotency
-- backstop across outbox dispatch retries: a replayed dispatch mints no
-- sibling. `outbox_event_id` is a value linkage, deliberately not an FK —
-- subject erasure may remove transport-history outbox rows while operator
-- delivery history remains inspectable. Subscription references RESTRICT so
-- §10's zero-reference hard-delete gate is database-backed.
CREATE TABLE business.webhook_deliveries (
  tenant_id               uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  webhook_subscription_id uuid NOT NULL,
  outbox_event_id         uuid NOT NULL,
  status                  text NOT NULL DEFAULT 'pending',
  attempts                integer NOT NULL DEFAULT 0,
  next_attempt_at         timestamptz,
  response_status         integer,
  last_error              text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  delivered_at            timestamptz,
  purged_at               timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT webhook_deliveries_tenant_subscription_outbox_event_key
      UNIQUE (tenant_id, webhook_subscription_id, outbox_event_id),
  CHECK (status IN ('pending', 'delivered', 'failed', 'cancelled')),
  CHECK (attempts >= 0 AND attempts <= 10),
  CHECK (response_status IS NULL OR (response_status >= 100 AND response_status <= 599)),
  FOREIGN KEY (tenant_id, webhook_subscription_id)
      REFERENCES business.webhook_subscriptions (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT webhook_deliveries_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT webhook_deliveries_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT webhook_deliveries_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- The worker's due set. `next_attempt_at` NULL on a pending row still means
-- due-immediately (the fan-out mint shape); the scan orders both forms.
CREATE INDEX webhook_deliveries_tenant_due_idx
  ON business.webhook_deliveries (tenant_id, status, next_attempt_at, created_at, id)
  WHERE status = 'pending';

CREATE INDEX webhook_deliveries_tenant_subscription_idx
  ON business.webhook_deliveries (tenant_id, webhook_subscription_id, created_at, id);

CREATE INDEX webhook_deliveries_tenant_outbox_event_idx
  ON business.webhook_deliveries (tenant_id, outbox_event_id);

ALTER TABLE business.webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.webhook_deliveries FORCE ROW LEVEL SECURITY;

CREATE POLICY webhook_deliveries_tenant_isolation
  ON business.webhook_deliveries
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- Delivery history is operator-inspectable runtime state, not an append-only
-- audit chain; grants therefore follow §19's standard DML configuration/
-- runtime-table posture. No runtime route exposes row deletion.
GRANT SELECT, INSERT, UPDATE, DELETE ON business.webhook_deliveries TO app_runtime;
