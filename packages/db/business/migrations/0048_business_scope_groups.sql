-- 0048 · target: business · kind: DDL — expand + RLS posture
-- business.scope_groups — the named, reusable scope collection (03 §3
-- scope columns' collection form, employee-core §8): a `user_roles`
-- binding may carry `scope_group_id` → the group's member bounds —
-- instead of repeating `scope_department_id`/`scope_location_id` per
-- row. Assign once, maintain centrally: adding office #21 to the group
-- widens every grant bound to it with ZERO user_roles writes —
-- membership resolves LIVE at scope-resolution time, never materialized
-- eagerly (org changes propagate).
--
-- Shape follows the skills/qualification-types tenant-catalog precedent: name +
-- name_normalized (GENERATED punct→space, collapse ws, trim, lower) +
-- the §10 reference profile; `UNIQUE (tenant_id, name_normalized) WHERE
-- deleted_at IS NULL` — a search key, not a §10 code (archiving
-- releases the namespace).
CREATE TABLE business.scope_groups (
  tenant_id       uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  name_normalized text GENERATED ALWAYS AS (
      lower(btrim(regexp_replace(regexp_replace(name, '[[:punct:]]+', ' ', 'g'), '\s+', ' ', 'g')))
    ) STORED,
  description     text,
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
  CONSTRAINT scope_groups_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT scope_groups_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT scope_groups_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE UNIQUE INDEX scope_groups_tenant_id_name_normalized_live_key
  ON business.scope_groups (tenant_id, name_normalized)
  WHERE deleted_at IS NULL;

ALTER TABLE business.scope_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.scope_groups FORCE ROW LEVEL SECURITY;

CREATE POLICY scope_groups_tenant_isolation ON business.scope_groups
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.scope_groups TO app_runtime;

-- business.scope_group_members — ONE bound per row (department_id XOR
-- location_id, CHECK-enforced) so every member is a plain composite FK;
-- no polymorphic member table. Both FKs RESTRICT: a referenced org node
-- can't leave a group bound dangling (the member must be removed first
-- — force-admin-awareness is the intent) and the group row can't delete
-- under members (the §10 references gate makes the same rule legible).
-- Partial uniques dedupe one bound per (group, target).
CREATE TABLE business.scope_group_members (
  tenant_id      uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  scope_group_id uuid NOT NULL,
  department_id  uuid,
  location_id    uuid,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK ((department_id IS NULL) <> (location_id IS NULL)),
  FOREIGN KEY (tenant_id, scope_group_id)
      REFERENCES business.scope_groups (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, department_id)
      REFERENCES business.departments (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, location_id)
      REFERENCES business.locations (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT scope_group_members_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT scope_group_members_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT scope_group_members_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE UNIQUE INDEX scope_group_members_group_department_key
  ON business.scope_group_members (tenant_id, scope_group_id, department_id)
  WHERE department_id IS NOT NULL;
CREATE UNIQUE INDEX scope_group_members_group_location_key
  ON business.scope_group_members (tenant_id, scope_group_id, location_id)
  WHERE location_id IS NOT NULL;
CREATE INDEX scope_group_members_tenant_group_idx
  ON business.scope_group_members (tenant_id, scope_group_id);
CREATE INDEX scope_group_members_tenant_department_idx
  ON business.scope_group_members (tenant_id, department_id);
CREATE INDEX scope_group_members_tenant_location_idx
  ON business.scope_group_members (tenant_id, location_id);

ALTER TABLE business.scope_group_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.scope_group_members FORCE ROW LEVEL SECURITY;

CREATE POLICY scope_group_members_tenant_isolation ON business.scope_group_members
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.scope_group_members TO app_runtime;

-- Scope-FK ordering exception (adr/0009): user_roles is created before
-- scope_groups, so the composite target FK cannot be declared inline in
-- 0016. It lands here, in the referencing target's create migration.
-- Pre-release consolidation removes the transitional six-column unique
-- entirely: 0016 carries only the canonical eight-column NULLS NOT
-- DISTINCT unique over (tenant_id, user_id, role_id, scope_type,
-- scope_department_id, scope_location_id, scope_manager_id, scope_group_id).
ALTER TABLE business.user_roles
  ADD CONSTRAINT user_roles_tenant_scope_group_fkey
    FOREIGN KEY (tenant_id, scope_group_id)
    REFERENCES business.scope_groups (tenant_id, id)
    ON DELETE RESTRICT;
