-- 0069 · target: business · kind: DDL — expand + RLS posture
-- business.notification_preferences — `03` §8
-- NotificationPreference (P3-T1): the per-user category×channel
-- suppression matrix. `category` is an OPEN vocabulary
-- (`approval | leave | security | announcement | documents | …` —
-- leave.md §12.2's deliberately extensible list; the `documents`
-- name is its recorded addition). `security` stays UNSUPPRESSIBLE —
-- app-enforced (a security notification always delivers; a disabled
-- pref row for it is honored-never). The (user, category, channel)
-- unique keeps the matrix a single row per cell.
-- `user_id` → composite CASCADE — preferences die with the account.
CREATE TABLE business.notification_preferences (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL,
  category   text NOT NULL,
  channel    text NOT NULL,
  enabled    boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, user_id, category, channel),
  CHECK (channel IN ('inapp', 'email', 'push')),
  FOREIGN KEY (tenant_id, user_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT notification_preferences_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT notification_preferences_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT notification_preferences_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX notification_preferences_tenant_user_idx
  ON business.notification_preferences (tenant_id, user_id);

ALTER TABLE business.notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.notification_preferences FORCE ROW LEVEL SECURITY;

CREATE POLICY notification_preferences_tenant_isolation ON business.notification_preferences
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.notification_preferences TO app_runtime;
