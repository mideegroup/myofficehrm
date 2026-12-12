-- 0066 · target: business · kind: DDL — expand + RLS posture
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
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.custom_field_definitions.idempotency_key — config-engine
-- §10.1 carries `Idempotency-Key` on field-definition creates (the
-- `13` §5 replay posture): a double-submit resolves to the FIRST mint,
-- a foreign-key reuse 409s `STUDIO_IDEMPOTENCY_CONFLICT`. Additive
-- nullable column; only key-bearing posts compete, so a partial unique
-- index is the dedupe primitive. Tenant-prefixed like every shared-schema
-- unique (one tenant's key never collides with another's).
--
-- The replay comparison must name the ORIGINAL request, not the row's later
-- mutable state. Store the normalized payload fingerprint beside the
-- tenant-scoped idempotency key so post-create edits cannot change which
-- retry is a replay.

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
  idempotency_key  text,
  idempotency_fingerprint text,
  active         boolean NOT NULL DEFAULT true,
  schema_version integer NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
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
  CHECK (schema_version > 0),
  CONSTRAINT custom_field_definitions_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT custom_field_definitions_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT custom_field_definitions_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE UNIQUE INDEX custom_field_definitions_tenant_idempotency_key
  ON business.custom_field_definitions (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

ALTER TABLE business.custom_field_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.custom_field_definitions FORCE ROW LEVEL SECURITY;

CREATE POLICY custom_field_definitions_tenant_isolation
  ON business.custom_field_definitions
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

-- §15: defs are admin content — standard DML, no append-only posture.
GRANT SELECT, INSERT, UPDATE, DELETE ON business.custom_field_definitions TO app_runtime;
