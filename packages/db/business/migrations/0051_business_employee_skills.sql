-- 0051 · target: business · kind: DDL — expand + RLS posture
-- business.skills — the tenant-curated skill CATALOG (employee-core §6,
-- catalog pattern): name + name_normalized (GENERATED: punctuation →
-- space, collapse whitespace, trim, lower) + is_default (suggestion
-- visibility ONLY — never an approval gate; every live row is usable)
-- + merged_skill_id (redirect tombstone; one hop, never a chain) + the
-- §10 reference profile (active/deleted_at/purged_at/created_by).
-- `UNIQUE (tenant_id, name_normalized) WHERE deleted_at IS NULL` binds
-- LIVE rows only — archiving releases the namespace (name_normalized is
-- a search key, NOT a §10 business code; no forever-reservation).
--
-- business.employee_skills — employee-core §6 Skill: skill_id (composite
-- RESTRICT FK → skills — a referenced catalog row can't archive until a
-- merge repoints it) + level (§6 starter vocabulary as CHECK) + optional
-- years_of_experience. UNIQUE (tenant_id, employee_id, skill_id): one
-- row per employee per skill — merge dedupe is well-defined. CASCADE on
-- employee delete — dies with the parent. Not a field group: base
-- `employee:read`/`employee:write` govern.
CREATE TABLE business.skills (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  name_normalized text GENERATED ALWAYS AS (
      lower(btrim(regexp_replace(regexp_replace(name, '[[:punct:]]+', ' ', 'g'), '\s+', ' ', 'g')))
    ) STORED,
  category        text,
  is_default      boolean NOT NULL DEFAULT false,
  merged_skill_id uuid,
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
  FOREIGN KEY (tenant_id, merged_skill_id)
      REFERENCES business.skills (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT skills_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT skills_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT skills_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE UNIQUE INDEX skills_tenant_id_name_normalized_live_key
  ON business.skills (tenant_id, name_normalized)
  WHERE deleted_at IS NULL;

ALTER TABLE business.skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.skills FORCE ROW LEVEL SECURITY;

CREATE POLICY skills_tenant_isolation ON business.skills
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.skills TO app_runtime;

CREATE TABLE business.employee_skills (
  tenant_id           uuid NOT NULL,
  id                  uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id         uuid NOT NULL,
  skill_id            uuid NOT NULL,
  level               text NOT NULL,
  years_of_experience numeric,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employee_id, skill_id),
  CHECK (level IN ('beginner', 'intermediate', 'advanced', 'expert')),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  FOREIGN KEY (tenant_id, skill_id)
      REFERENCES business.skills (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_skills_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_skills_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employee_skills_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE INDEX employee_skills_tenant_employee_idx
  ON business.employee_skills (tenant_id, employee_id);
CREATE INDEX employee_skills_tenant_skill_idx
  ON business.employee_skills (tenant_id, skill_id);

ALTER TABLE business.employee_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.employee_skills FORCE ROW LEVEL SECURITY;

CREATE POLICY employee_skills_tenant_isolation ON business.employee_skills
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.employee_skills TO app_runtime;
