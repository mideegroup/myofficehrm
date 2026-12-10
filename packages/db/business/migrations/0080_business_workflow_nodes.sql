-- 0080 · target: business · kind: DDL — expand + RLS posture
-- business.workflow_nodes — workflow-reporting §2.3/§4.1: one node content
-- row of exactly one workflow version. `key` is the export/import identity
-- inside that graph version, never a database id; `type` is the closed
-- node vocabulary fixed in code; `config` is declarative JSON only — the
-- grammar validator owns its shape and the executable-content exclusion.
-- Nodes CASCADE only to their owning version (§19's dependent-content
-- posture). The secondary `(tenant_id, workflow_version_id, id)` unique is
-- not redundant: it is the composite target transitions use to prove both
-- endpoints live in the SAME version.
CREATE TABLE business.workflow_nodes (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  workflow_version_id  uuid NOT NULL,
  key                  text NOT NULL,
  type                 text NOT NULL,
  config               jsonb NOT NULL DEFAULT '{}'::jsonb,
  schema_version       integer NOT NULL,
  created_by           uuid, -- value ref → users; NULL = system
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  deleted_at           timestamptz,
  purged_at            timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, workflow_version_id, key),
  UNIQUE (tenant_id, workflow_version_id, id),
  CHECK (btrim(key) <> ''),
  CHECK (type IN ('trigger', 'condition', 'approval', 'notification',
                  'update-field', 'create-task', 'reject', 'complete',
                  'timeout', 'escalate')),
  CHECK (schema_version > 0),
  FOREIGN KEY (tenant_id, workflow_version_id)
    REFERENCES business.workflow_versions (tenant_id, id)
    ON DELETE CASCADE
);

CREATE INDEX workflow_nodes_tenant_version_idx
  ON business.workflow_nodes (tenant_id, workflow_version_id);

ALTER TABLE business.workflow_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.workflow_nodes FORCE ROW LEVEL SECURITY;

CREATE POLICY workflow_nodes_tenant_isolation
  ON business.workflow_nodes
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.workflow_nodes TO app_runtime;
