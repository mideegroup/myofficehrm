-- 0089 · target: business · kind: DDL — expand + RLS posture
-- business.report_definitions — workflow-reporting §11.1: the versioned
-- report definition row. Canon names no logical parent entity, so the
-- tenant-authored `version` chain lives directly on this table. `key_normalized`
-- is forever-reserved across visibility states; the two partial uniques are
-- the lifecycle machine's structural race resolution (at most one draft and
-- one published per key). `data_source` is deliberately an indexed column
-- outside the JSONB payload — registry-drift scans must never depend on
-- JSONB extraction — while `definition` carries only the declarative §12.2
-- payload. Membership in the code-owned data-source registry is application
-- validation; SQL keeps the key shape honest without making every future
-- registry amendment a schema-contract migration.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.report_definitions idempotency — workflow-reporting §15.1 rides
-- the 02 §10 convention exactly as §9.2 did for workflow_versions: row-minting
-- definition creates/revisions carry Idempotency-Key. The immutable draft
-- version row is the minted row, so it stores the key + normalized payload
-- fingerprint. Additive nullable columns plus a tenant-scoped partial
-- unique; existing rows simply have no receipt.

CREATE TABLE business.report_definitions (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  key            text NOT NULL,
  key_normalized text GENERATED ALWAYS AS (lower(btrim(key))) STORED,
  version        integer NOT NULL,
  schema_version integer NOT NULL,
  status         text NOT NULL DEFAULT 'draft',
  name           text NOT NULL,
  description    text,
  data_source    text NOT NULL,
  definition     jsonb NOT NULL,
  published_at   timestamptz,
  -- value ref → users
  published_by   uuid,
  idempotency_key text,
  idempotency_fingerprint text,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key_normalized, version),
  CHECK (key ~ '^[a-z][a-z0-9-]{0,63}$'),
  CHECK (version > 0),
  CHECK (schema_version > 0),
  CHECK (status IN ('draft', 'published', 'superseded')),
  CHECK (data_source ~ '^[a-z][a-z0-9-]{0,63}$'),
  CHECK (btrim(name) <> ''),
  CONSTRAINT report_definitions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT report_definitions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT report_definitions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT report_definitions_published_by_actor_fkey
    FOREIGN KEY (tenant_id, published_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX report_definitions_tenant_data_source_idx
  ON business.report_definitions (tenant_id, data_source);

-- §11.1: at most ONE open draft per tenant-facing key.
CREATE UNIQUE INDEX report_definitions_one_draft_per_key
  ON business.report_definitions (tenant_id, key)
  WHERE status = 'draft';

-- §11.1: at most ONE published executable version per tenant-facing key.
CREATE UNIQUE INDEX report_definitions_one_published_per_key
  ON business.report_definitions (tenant_id, key)
  WHERE status = 'published';

CREATE UNIQUE INDEX report_definitions_tenant_idempotency_key
  ON business.report_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.report_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.report_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY report_definitions_tenant_isolation
  ON business.report_definitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §19: definitions are tenant configuration — standard DML. Lifecycle
-- immutability/zero-reference rules are application invariants audited in
-- the same transaction; they are not an append-only grant posture.
GRANT SELECT, INSERT, UPDATE, DELETE ON business.report_definitions TO app_runtime;
