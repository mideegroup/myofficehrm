-- 0068 · target: business · kind: DDL — expand + RLS posture
-- business.notifications — `03` §8 Notification (P3-T1; leave.md
-- §12.2 lands the in-app channel): one row per recipient per event.
-- `type` is the outbox event type — open vocabulary
-- (`leave.requested`, `document.expiring`, … — no CHECK, the event
-- registry is code-owned). `channel` is the canon trio
-- (inapp | email | push) — `inapp` lands Phase 3; `email`/`push`
-- ride `06` §5's EmailProvider/NotificationProvider seam when they
-- land — the column already models them. `payload` carries the
-- render inputs (event refs by value). `read_at` is the read-state;
-- `delivery_status` the provider-class state — NULL legal (in-app
-- rows have no delivery pipeline).
-- `user_id` → composite CASCADE — a notification is valueless
-- without its recipient (the sessions precedent; §14's
-- valueless-child class).
CREATE TABLE business.notifications (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL,
  type            text NOT NULL,
  channel         text NOT NULL,
  payload         jsonb NOT NULL,
  read_at         timestamptz,
  delivery_status text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at       timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (channel IN ('inapp', 'email', 'push')),
  FOREIGN KEY (tenant_id, user_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT notifications_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT notifications_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT notifications_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX notifications_tenant_user_idx
  ON business.notifications (tenant_id, user_id);
-- The unread-badge query (user's rows where read_at IS NULL) — partial
-- so the index stays small as read rows accumulate.
CREATE INDEX notifications_tenant_user_unread_idx
  ON business.notifications (tenant_id, user_id)
  WHERE read_at IS NULL;

ALTER TABLE business.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.notifications FORCE ROW LEVEL SECURITY;

CREATE POLICY notifications_tenant_isolation ON business.notifications
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §14: read-state transitions only — INSERT derives, UPDATE marks
-- read_at/delivery_status; DELETE is never a runtime path.
GRANT SELECT, INSERT, UPDATE ON business.notifications TO app_runtime;
REVOKE DELETE ON business.notifications FROM app_runtime;
