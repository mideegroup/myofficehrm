-- 0079 · target: business · kind: DDL — expand + RLS posture
-- business.workflow_versions — workflow-reporting §2.2: one immutable
-- graph version chain per logical definition. `version` is the
-- tenant-authored revision (monotonic per definition — service-enforced);
-- `schema_version` is the payload grammar version (§3.3), and table-shape
-- evolution remains product migration. The two partial uniques are the
-- lifecycle machine's structural race resolution: at most one draft and
-- at most one published version per definition. Superseded rows are
-- immutable history by application invariant + audit, never by an
-- append-only grant posture (§19's standard-DML rule).
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.workflow_versions idempotency — workflow-reporting §9.2 rides
-- the 02 §10 convention: row-minting definition creates/revisions carry
-- Idempotency-Key. The immutable draft version row is the minted row, so
-- it stores the key + normalized payload fingerprint exactly like the
-- Phase-4 composite definitions. Additive nullable columns plus a
-- tenant-scoped partial unique; existing rows simply have no receipt.

CREATE TABLE business.workflow_versions (
  tenant_id               uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  workflow_definition_id  uuid NOT NULL,
  version                 integer NOT NULL,
  schema_version          integer NOT NULL,
  status                  text NOT NULL DEFAULT 'draft',
  published_at            timestamptz,
  -- value ref → users
  published_by            uuid,
  idempotency_key          text,
  idempotency_fingerprint  text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at               timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, workflow_definition_id, version),
  CHECK (version > 0),
  CHECK (schema_version > 0),
  CHECK (status IN ('draft', 'published', 'superseded')),
  FOREIGN KEY (tenant_id, workflow_definition_id)
      REFERENCES business.workflow_definitions (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT workflow_versions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_versions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_versions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_versions_published_by_actor_fkey
    FOREIGN KEY (tenant_id, published_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX workflow_versions_tenant_definition_idx
  ON business.workflow_versions (tenant_id, workflow_definition_id);

-- §2.2: at most ONE open draft per logical definition.
CREATE UNIQUE INDEX workflow_versions_one_draft_per_definition
  ON business.workflow_versions (tenant_id, workflow_definition_id)
  WHERE status = 'draft';

-- §2.2: at most ONE published version per logical definition. Because the
-- definition itself is unique per type/key, this is also the
-- one-published-per-key guarantee — the studio-composite belt posture.
CREATE UNIQUE INDEX workflow_versions_one_published_per_definition
  ON business.workflow_versions (tenant_id, workflow_definition_id)
  WHERE status = 'published';

CREATE UNIQUE INDEX workflow_versions_tenant_idempotency_key
  ON business.workflow_versions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.workflow_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.workflow_versions FORCE ROW LEVEL SECURITY;

CREATE POLICY workflow_versions_tenant_isolation
  ON business.workflow_versions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.workflow_versions TO app_runtime;
