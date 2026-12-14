-- 0087 · target: business · kind: DDL — expand + RLS posture
-- business.workflow_transitions — workflow-reporting §2.3/§4.2: one
-- outcome edge inside exactly one workflow version. `outcome` is the
-- closed transition vocabulary; the per-`(from_node_id, outcome)` unique
-- is the single-active-path rule's structural half (duplicate outcome
-- fan-out is invalid rather than ordered). Endpoint references are
-- composite FKs carrying `workflow_version_id`, so cross-version edges
-- are impossible by construction. They are RESTRICT, not CASCADE: a
-- transition is owned by the version, not by either endpoint node — §19
-- reserves CASCADE for the owning definition/version chain. Draft graph
-- edits therefore remove/repoint edges before removing a node; version
-- hard-delete still cascades the whole dependent content tree from the
-- version edge.
CREATE TABLE business.workflow_transitions (
  tenant_id            uuid NOT NULL,
  id                   uuid NOT NULL DEFAULT gen_random_uuid(),
  workflow_version_id  uuid NOT NULL,
  from_node_id         uuid NOT NULL,
  to_node_id           uuid NOT NULL,
  outcome              text NOT NULL,
  schema_version       integer NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at            timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, workflow_version_id, from_node_id, outcome),
  CHECK (outcome IN ('always', 'true', 'false', 'approved', 'rejected',
                       'timeout')),
  CHECK (schema_version > 0),
  FOREIGN KEY (tenant_id, workflow_version_id)
      REFERENCES business.workflow_versions (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, workflow_version_id, from_node_id)
      REFERENCES business.workflow_nodes (tenant_id, workflow_version_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, workflow_version_id, to_node_id)
      REFERENCES business.workflow_nodes (tenant_id, workflow_version_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_transitions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_transitions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_transitions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX workflow_transitions_tenant_version_idx
  ON business.workflow_transitions (tenant_id, workflow_version_id);
CREATE INDEX workflow_transitions_tenant_from_node_idx
  ON business.workflow_transitions (tenant_id, workflow_version_id, from_node_id);
CREATE INDEX workflow_transitions_tenant_to_node_idx
  ON business.workflow_transitions (tenant_id, workflow_version_id, to_node_id);

ALTER TABLE business.workflow_transitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.workflow_transitions FORCE ROW LEVEL SECURITY;

CREATE POLICY workflow_transitions_tenant_isolation
  ON business.workflow_transitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.workflow_transitions TO app_runtime;
