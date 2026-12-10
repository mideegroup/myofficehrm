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
  created_by      uuid,
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  purged_at       timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 100)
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
  rowversion    bigint      NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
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

-- user_roles gains the fourth scope bound: `scope_group_id` — nullable,
-- composite RESTRICT FK → scope_groups (a grant can't outlive the group
-- it bounds on: group archive is app-gated on zero user_roles, and the
-- FK blocks the physical delete). The scope-unique key gains the column
-- (NULLS NOT DISTINCT precedent — two identical bindings collapse).
--
-- EXPAND-ONLY (14 §3 — a breaking business-schema migration is a
-- defect): the previous release's role-binding upsert arbiters on the
-- SIX-column unique — PostgreSQL infers an ON CONFLICT arbiter by exact
-- column match, so dropping it here fails the still-running N−1 code
-- mid-rollout (tenant provisioning's ensureUserRole dies on inference,
-- not on data). The old unique therefore STAYS as a second arbiter
-- during the transition window: the six-column shape keeps serving old
-- writers while the seven-column shape serves new ones. The deliberate
-- window constraint: one (tenant, user, role, dept, loc, mgr) key
-- admits at most ONE group binding until the CONTRACT step drops the
-- old constraint — a follow-up migration, shipped only after every
-- pre-scope-group writer retires. compat/005-user-roles.sql replays the
-- N−1 upsert shape as the regression gate.
ALTER TABLE business.user_roles
  ADD COLUMN scope_group_id uuid,
  ADD CONSTRAINT user_roles_tenant_scope_group_fkey
    FOREIGN KEY (tenant_id, scope_group_id)
    REFERENCES business.scope_groups (tenant_id, id)
    ON DELETE RESTRICT,
  ADD CONSTRAINT user_roles_tenant_id_user_id_role_id_scope_key
    UNIQUE NULLS NOT DISTINCT (
      tenant_id, user_id, role_id,
      scope_department_id, scope_location_id, scope_manager_id,
      scope_group_id
    );

CREATE INDEX user_roles_tenant_scope_group_idx
  ON business.user_roles (tenant_id, scope_group_id);
