-- 0069 · target: business · kind: DDL — expand + RLS posture
-- business.form_fields — config-engine §2.3: one field cell inside one
-- section of one form version. `binding_kind` is the closed builtin|custom
-- pair. `binding_ref` is the portable registry reference — builtin:
-- FIELD_BINDINGS[target] id; custom: custom_field_definitions.key. The
-- nullable `custom_field_definition_id` is the row-local composite FK
-- mirror §15 names for custom bindings: RESTRICT, because config is never
-- disposable — archive works, hard delete gates on zero references. The
-- CHECK binds the mirror to exactly the custom rows; builtin bindings
-- carry no row FK (their registry is code). `overrides` is the §2.3
-- tighten-only JSONB bag — grammar-validated at write, no FKs for refs
-- inside the blob. Children cascade to their section/version tree.
CREATE TABLE business.form_fields (
  tenant_id                   uuid NOT NULL,
  id                          uuid NOT NULL DEFAULT gen_random_uuid(),
  form_section_id             uuid NOT NULL,
  key                         text NOT NULL,
  position                    integer NOT NULL,
  binding_kind                text NOT NULL,
  binding_ref                 text NOT NULL,
  custom_field_definition_id  uuid,
  overrides                   jsonb NOT NULL DEFAULT '{}'::jsonb,
  schema_version              integer NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at                   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, form_section_id, key),
  CHECK (key ~ '^[a-z][a-z0-9-]{0,63}$'),
  CHECK (binding_kind IN ('builtin', 'custom')),
  CHECK ((binding_kind = 'custom') =
           (custom_field_definition_id IS NOT NULL)),
  CHECK (schema_version > 0),
  FOREIGN KEY (tenant_id, form_section_id)
      REFERENCES business.form_sections (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, custom_field_definition_id)
      REFERENCES business.custom_field_definitions (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT form_fields_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT form_fields_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT form_fields_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX form_fields_tenant_form_section_idx
  ON business.form_fields (tenant_id, form_section_id);
CREATE INDEX form_fields_tenant_custom_field_definition_idx
  ON business.form_fields (tenant_id, custom_field_definition_id);

ALTER TABLE business.form_fields ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.form_fields FORCE ROW LEVEL SECURITY;

CREATE POLICY form_fields_tenant_isolation
  ON business.form_fields
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.form_fields TO app_runtime;
