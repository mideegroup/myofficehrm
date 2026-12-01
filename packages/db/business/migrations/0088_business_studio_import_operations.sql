-- 0088 · target: business · kind: DDL — expand + RLS posture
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
  created_at               timestamptz NOT NULL DEFAULT now(),
  created_by               uuid, -- value ref → users; NULL = system
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key)
);

ALTER TABLE business.studio_import_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.studio_import_operations FORCE ROW LEVEL SECURITY;

CREATE POLICY studio_import_operations_tenant_isolation
  ON business.studio_import_operations
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT ON business.studio_import_operations TO app_runtime;
