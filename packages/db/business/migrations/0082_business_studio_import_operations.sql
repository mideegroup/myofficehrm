-- 0082 · target: business · kind: DDL — expand + RLS posture
-- business.studio_import_operations — config-engine §8.3/§10.1: the import
-- apply verb's tenant-scoped idempotency receipt. A bundle apply mints a
-- variable-size draft set, so no single definition row can carry the replay
-- key the way form/field creates do. The receipt stores the first apply's
-- normalized-request fingerprint + exact per-def transcript: same-key replay
-- returns that transcript without rewriting drafts; foreign reuse 409s
-- STUDIO_IDEMPOTENCY_CONFLICT. Append-only by grant posture — the receipt is
-- the replay contract, never mutable operational state.
CREATE TABLE business.studio_import_operations (
  tenant_id                uuid NOT NULL,
  id                       uuid NOT NULL DEFAULT gen_random_uuid(),
  idempotency_key          text NOT NULL,
  idempotency_fingerprint  text NOT NULL,
  result                   jsonb NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  CONSTRAINT studio_import_operations_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT studio_import_operations_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT studio_import_operations_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.studio_import_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.studio_import_operations FORCE ROW LEVEL SECURITY;

CREATE POLICY studio_import_operations_tenant_isolation
  ON business.studio_import_operations
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON business.studio_import_operations TO app_runtime;

-- The REVOKE below is load-bearing, not belt-and-braces (the audit_logs
-- precedent): bootstrap's default-privileges net auto-grants full DML to
-- app_runtime on every table the migration role creates, but the receipt
-- is append-only by design — it is the replay contract, and rewriting or
-- deleting receipt history is exactly what idempotency evidence exists to
-- prevent. The runtime role must not hold either verb; `app_migration`
-- (owner) retains full rights for fixture teardown and erasure.
REVOKE UPDATE, DELETE ON business.studio_import_operations FROM app_runtime;
