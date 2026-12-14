-- 0052 · target: business · kind: DDL — expand + RLS posture
-- business.qualification_types — the tenant-curated qualification-type
-- CATALOG (employee-core §6, catalog pattern — identical shape to
-- business.skills, minus `category`): name + name_normalized +
-- is_default (suggestion only) + merged_type_id tombstone + the §10
-- reference profile. Seeded at provisioning with the canon starter
-- vocabulary (BSc|MSc|PhD|MBA|Professional Qualification|Higher
-- Diploma|Diploma|Certificate — is_default=true, created_by=system).
-- `UNIQUE (tenant_id, name_normalized) WHERE deleted_at IS NULL` —
-- live namespace only.
--
-- business.employee_qualifications — employee-core §6 Qualification:
-- qualification_type_id (the CLASS — composite RESTRICT FK →
-- qualification_types) + title (free text — the SPECIFIC attainment,
-- "BSc" vs "Computer Science"; the type/title split is deliberate) +
-- institution (+ field, completed/expiry dates, optional attachment).
-- NO dedupe unique — an employee legitimately holds two BScs, so merge
-- repointing here is collision-free by design. `attachment_file_object_id`
-- is a composite RESTRICT FK → business.file_objects; the employee FK is
-- CASCADE. Not a field group: base `employee:read`/`employee:write`.
CREATE TABLE business.qualification_types (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  name_normalized text GENERATED ALWAYS AS (
      lower(btrim(regexp_replace(regexp_replace(name, '[[:punct:]]+', ' ', 'g'), '\s+', ' ', 'g')))
    ) STORED,
  is_default      boolean NOT NULL DEFAULT false,
  merged_type_id  uuid,
  active          boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at       timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 100),
  FOREIGN KEY (tenant_id, merged_type_id)
      REFERENCES business.qualification_types (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT qualification_types_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT qualification_types_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT qualification_types_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE UNIQUE INDEX qualification_types_tenant_id_name_normalized_live_key
  ON business.qualification_types (tenant_id, name_normalized)
  WHERE deleted_at IS NULL;

ALTER TABLE business.qualification_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.qualification_types FORCE ROW LEVEL SECURITY;

CREATE POLICY qualification_types_tenant_isolation ON business.qualification_types
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.qualification_types TO app_runtime;

CREATE TABLE business.employee_qualifications (
  tenant_id                  uuid NOT NULL,
  id                         uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id                uuid NOT NULL,
  qualification_type_id      uuid NOT NULL,
  title                      text NOT NULL,
  institution                text,
  field                      text,
  expiry_date                date,
  attachment_file_object_id  uuid,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  completed_at               date,
  PRIMARY KEY (tenant_id, id),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, qualification_type_id)
      REFERENCES business.qualification_types (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, attachment_file_object_id)
      REFERENCES business.file_objects (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_qualifications_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_qualifications_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_qualifications_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX employee_qualifications_tenant_employee_idx
  ON business.employee_qualifications (tenant_id, employee_id);
CREATE INDEX employee_qualifications_tenant_type_idx
  ON business.employee_qualifications (tenant_id, qualification_type_id);

ALTER TABLE business.employee_qualifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.employee_qualifications FORCE ROW LEVEL SECURITY;

CREATE POLICY employee_qualifications_tenant_isolation ON business.employee_qualifications
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.employee_qualifications TO app_runtime;
