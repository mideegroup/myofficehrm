-- 0093 · target: business · kind: DDL — expand + RLS posture
-- business.record_locks — spec 03 §8 RecordLock (config-engine §7.5's
-- optional edit lock): who is editing which record, since when. One row
-- per locked record; the row's existence IS the lock.
--
-- `record_type` names a module's registered record type and `record_id`
-- is a VALUE reference to a table only that module knows, so neither can
-- carry an FK: the module removes the lock when its record goes away, and
-- erasure reaches it through the manifest.
--
-- Locks never expire. Taking one inserts, releasing or unlocking deletes;
-- nothing ever updates a row, so app_runtime holds no UPDATE — a lock can
-- not be handed to someone else in place.
CREATE TABLE business.record_locks (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  record_type  text NOT NULL,
  record_id    uuid NOT NULL,
  holder_id    uuid NOT NULL,
  locked_at    timestamptz NOT NULL DEFAULT now(),
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT record_locks_tenant_record_key
      UNIQUE (tenant_id, record_type, record_id),
  CONSTRAINT record_locks_record_type_check
      CHECK (btrim(record_type) <> ''),
  CONSTRAINT record_locks_holder_fkey
    FOREIGN KEY (tenant_id, holder_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT record_locks_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT record_locks_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT record_locks_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- The Locked Records page reads oldest first.
CREATE INDEX record_locks_tenant_locked_at_idx
  ON business.record_locks (tenant_id, locked_at, id);

ALTER TABLE business.record_locks ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.record_locks FORCE ROW LEVEL SECURITY;

CREATE POLICY record_locks_tenant_isolation ON business.record_locks
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, DELETE ON business.record_locks TO app_runtime;
REVOKE UPDATE ON business.record_locks FROM app_runtime;
