-- 0075 · target: business · kind: DDL — expand + RLS posture
-- business.custom_field_definitions — config-engine §2.2: the config ATOM.
-- One row per tenant-authored field; `active` + the §10 visibility layer,
-- NO draft/publish versioning (atoms deactivate, they don't version — a
-- label fix is live, audit carries the trail). `key` is the value store's
-- JSONB key and is immutable after create; `target`/`type`/`field_group`
-- are §3.2's frozen axes (`type`/`field_group` reference-gated by the
-- service, never a free-form migration concern). `key_normalized` is the
-- forever-reservation column §15 names: the unique is deliberately NOT
-- partial — archived/purged defs still hold their keys so restore never
-- collides. `config` is the §3.1 type-specific JSONB grammar (including
-- the §9.2 access axes); validation is write-path strict, not executable
-- content. `schema_version NOT NULL` — the uniform def-table rule.
CREATE TABLE business.custom_field_definitions (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  key            text NOT NULL,
  key_normalized text GENERATED ALWAYS AS (lower(btrim(key))) STORED,
  target         text NOT NULL,
  type           text NOT NULL,
  label          text NOT NULL,
  help_text      text,
  field_group    text,
  config         jsonb NOT NULL DEFAULT '{}'::jsonb,
  active         boolean NOT NULL DEFAULT true,
  schema_version integer NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid, -- value ref → users; NULL = system
  deleted_at     timestamptz,
  purged_at      timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, target, key_normalized),
  CHECK (key ~ '^[a-z][a-z0-9_]{0,63}$'),
  CHECK (type IN ('text', 'textarea', 'number', 'currency', 'date',
                  'date-time', 'boolean', 'email', 'phone', 'url',
                  'select', 'multi-select', 'radio', 'file', 'image',
                  'employee-ref', 'department-ref', 'location-ref')),
  CHECK (field_group IS NULL OR field_group IN
         ('compensation', 'financial', 'identity', 'documents', 'notes')),
  CHECK (schema_version > 0)
);

ALTER TABLE business.custom_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.custom_field_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY custom_field_definitions_tenant_isolation
  ON business.custom_field_definitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §15: defs are admin content — standard DML, no append-only posture.
GRANT SELECT, INSERT, UPDATE, DELETE ON business.custom_field_definitions TO app_runtime;
