-- 0095 · target: business · kind: DDL — expand + RLS posture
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
CREATE TABLE business.workflow_definitions (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  key            text NOT NULL,
  key_normalized text GENERATED ALWAYS AS (lower(btrim(key))) STORED,
  name           text NOT NULL,
  description    text,
  type           text NOT NULL,
  subject_type   text NOT NULL,
  created_by     uuid, -- value ref → users; NULL = system
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  deleted_at     timestamptz,
  purged_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, key_normalized),
  UNIQUE (tenant_id, type),
  CHECK (btrim(key) <> ''),
  CHECK (type = 'leave.request' AND subject_type = 'leaveRequest')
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
