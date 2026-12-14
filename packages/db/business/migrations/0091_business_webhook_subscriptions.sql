-- 0091 · target: business · kind: DDL — expand + RLS posture
-- business.webhook_subscriptions — workflow-reporting §16.1: tenant-scoped
-- outbound webhook configuration. `secret` is application-sealed under the
-- tenant DEK before it reaches the row (`07` §4; the plaintext exists only
-- in the create/rotate response). `events` is the exact code-owned event-type
-- set — application validation owns registry membership while SQL preserves
-- the array shape. `active` is the delivery-enable flag: false stops NEW
-- fan-out without erasing delivery history. Lifecycle columns follow 03 §10.
-- Idempotency columns are the 02 §10 row-mint receipt for POST creates.
CREATE TABLE business.webhook_subscriptions (
  tenant_id               uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  url                     text NOT NULL,
  secret                  text NOT NULL,
  events                  jsonb NOT NULL,
  active                  boolean NOT NULL DEFAULT true,
  idempotency_key         text,
  idempotency_fingerprint text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at               timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (btrim(url) <> ''),
  CHECK (length(url) <= 2048),
  CHECK (btrim(secret) <> ''),
  CHECK (jsonb_typeof(events) = 'array'),
  CONSTRAINT webhook_subscriptions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT webhook_subscriptions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT webhook_subscriptions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE UNIQUE INDEX webhook_subscriptions_tenant_idempotency_key
  ON business.webhook_subscriptions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX webhook_subscriptions_tenant_active_idx
  ON business.webhook_subscriptions (tenant_id, active)
  WHERE deleted_at IS NULL;

ALTER TABLE business.webhook_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.webhook_subscriptions FORCE ROW LEVEL SECURITY;

CREATE POLICY webhook_subscriptions_tenant_isolation
  ON business.webhook_subscriptions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §19: webhook configuration carries the standard tenant-scoped DML posture.
-- Secret plaintext never round-trips through these runtime privileges — the
-- repository boundary stores only tenant-DEK envelopes.
GRANT SELECT, INSERT, UPDATE, DELETE ON business.webhook_subscriptions TO app_runtime;
