-- 0068 · target: business · kind: DDL — expand + RLS posture
-- business.form_sections — config-engine §2.3: a content row of exactly
-- ONE form-definition version (composite CASCADE — dependent child with
-- no standalone business value, §10). `visibility` carries the §5
-- condition algebra as JSONB (NULL = always); the grammar validates at
-- write/publish, never executes in SQL. `schema_version NOT NULL` even on
-- children — they decode under their version row's grammar (§15). The
-- per-parent key unique keeps the tree addressable inside one version.
CREATE TABLE business.form_sections (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  form_definition_id  uuid NOT NULL,
  key                 text NOT NULL,
  title               text NOT NULL,
  position            integer NOT NULL,
  collapsible         boolean NOT NULL DEFAULT false,
  visibility          jsonb,
  schema_version      integer NOT NULL,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at           timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, form_definition_id, key),
  CHECK (key ~ '^[a-z][a-z0-9-]{0,63}$'),
  CHECK (schema_version > 0),
  FOREIGN KEY (tenant_id, form_definition_id)
      REFERENCES business.form_definitions (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT form_sections_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT form_sections_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT form_sections_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX form_sections_tenant_form_definition_idx
  ON business.form_sections (tenant_id, form_definition_id);

ALTER TABLE business.form_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.form_sections FORCE ROW LEVEL SECURITY;

CREATE POLICY form_sections_tenant_isolation
  ON business.form_sections
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.form_sections TO app_runtime;
