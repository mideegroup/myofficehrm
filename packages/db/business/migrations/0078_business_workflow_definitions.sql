-- 0078 · target: business · kind: DDL — expand + RLS posture
-- business.workflow_definitions — workflow-reporting §2.1: the LOGICAL
-- workflow. One definition per workflow `type` is structural
-- (`UNIQUE (tenant_id, type)`); conditional variation belongs inside the
-- graph, never in competing definitions. `key_normalized` reserves the
-- tenant-facing key across live/archived/purged rows (`03` §10's
-- forever rule — deliberately NOT partial). `type`/`subject_type` are
-- the exact code-owned subject-registry pair (`leaveRequest` /
-- `leave.request` in the Phase-3 core): tenants never invent either
-- value, and widening the pair vocabulary is a product-code migration,
-- not configuration. `key`/`type`/`subject_type` immutability is
-- lifecycle-service enforced; this schema-only card lands no mutable
-- service path. Visibility/audit columns follow §10; the logical row
-- carries no grammar payload itself, so `schema_version` lives on the
-- version/node/transition content rows (§2.2/§2.3).
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.workflow_definitions subject-pair vocabulary widens from the
-- P5-T1 leave-only bootstrap pair to the shape contract. Pair MEMBERSHIP is
-- validated against the code-owned runtime/declarative subject registry in
-- the application write/publish/import path; keeping the membership list in
-- SQL would make every future registry subject a schema-contract migration
-- and would also make the registry-provided test subject unpersistable.
-- Dropping the narrow pair CHECK strictly expands accepted rows; the shape
-- CHECK preserves the dotted/camelCase grammars already enforced by zod.
-- the original workflow_definitions create declared the pair CHECK without an explicit SQL name even though the
-- Drizzle schema named it. Existing migrated databases therefore carry the
-- PostgreSQL-generated `workflow_definitions_check`; fresh/schema-driven
-- fixtures may carry the Drizzle name. Drop either spelling before adding the
-- replacement under one canonical name.

CREATE TABLE business.workflow_definitions (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  key            text NOT NULL,
  key_normalized text GENERATED ALWAYS AS (lower(btrim(key))) STORED,
  name           text NOT NULL,
  description    text,
  type           text NOT NULL,
  subject_type   text NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key_normalized),
  UNIQUE (tenant_id, type),
  CHECK (btrim(key) <> ''),
  CONSTRAINT workflow_definitions_type_subject_shape_check
      CHECK (
        type ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$'
        AND subject_type ~ '^[a-z][A-Za-z0-9]{0,63}$'
      ),
  CONSTRAINT workflow_definitions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_definitions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT workflow_definitions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.workflow_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.workflow_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY workflow_definitions_tenant_isolation
  ON business.workflow_definitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §19: definitions are tenant configuration — standard DML. Lifecycle
-- immutability/zero-reference rules are application invariants audited in
-- the same transaction; they are not an append-only grant posture.
GRANT SELECT, INSERT, UPDATE, DELETE ON business.workflow_definitions TO app_runtime;
