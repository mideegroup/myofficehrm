-- 0064 · target: business · kind: DDL — expand + RLS posture
-- business.notification_templates — `03` §8 NotificationTemplate
-- (P3-T1): tenant-editable notification copy per channel + locale.
-- `locale` is MANDATORY — `02` §8's i18n foundation. `key` = the
-- outbox event type name (leave.md §12.2 — `leave.approved`,
-- `invite.sent`, …); `subject` is email-channel only. UNIQUE
-- (tenant_id, key, channel, locale) — canon; a template row is THE
-- rendering for its (key, channel, locale) cell.
-- A runtime table, not studio config — templates are tenant-edited
-- data with per-channel rendering (`03` §8's recorded placement;
-- Phase-4 may revisit studio ownership).
--
-- NO `active` column: §14's posture reserves the flag for
-- leave_types — the module's SOLE reference entity ("policy/request/
-- balance domain state is windows/status/derived, never `active`").
-- The `03` §8 canon lists `active` on the template — §14's
-- migration-shaping rules the posture narrower; a template's disable
-- path is §10's archive (`deleted_at`), and notification suppression
-- rides the preferences matrix (§12.2). Recorded deviation, not a
-- silent drop.
CREATE TABLE business.notification_templates (
  tenant_id  uuid NOT NULL,
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  key        text NOT NULL,
  channel    text NOT NULL,
  locale     text NOT NULL,
  subject    text,
  body       text NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at  timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key, channel, locale),
  CHECK (channel IN ('inapp', 'email', 'push')),
  CONSTRAINT notification_templates_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT notification_templates_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT notification_templates_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.notification_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.notification_templates FORCE ROW LEVEL SECURITY;

CREATE POLICY notification_templates_tenant_isolation ON business.notification_templates
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.notification_templates TO app_runtime;
