-- 0040 · target: business · kind: DDL — expand + RLS posture
-- business.employees — spec 03 §5 Employee + employee-core §2.1 (P2-T6):
-- the first DOMAIN-entity consumer of §10's two-layer record model.
-- The domain lifecycle (`status` — business truth; moved only by §3.2
-- lifecycle events) and the visibility lifecycle (`deleted_at`/
-- `purged_at` — administrative truth) are orthogonal: archive/purge/
-- restore never write `status`, and no lifecycle event ever writes
-- `deleted_at`. There is deliberately NO `active` column — a domain
-- entity's "active" notion is its `status`, not a boolean flag.
--
-- `employee_number`, `legal_entity_id`, `department_id`,
-- `position_id`, `location_id`, `manager_id`, `work_schedule_id`,
-- `holiday_calendar_id` are DENORMALIZED mirrors of the active
-- Employment row (employee-core §2.1 — list/grid reads don't join);
-- the lifecycle write path updates them in the same transaction as the
-- employment/event write that moves them, and mirror drift is a
-- defect. `personal_email`/`date_of_birth` are the `identity` field
-- group (03 §9 — scoped + audited, NOT encrypted).
--
-- `user_id` carries the §2.1 link: UNIQUE (tenant_id, user_id) WHERE
-- user_id IS NOT NULL — a User links at most one Employee; unlinked
-- employees stay legal (the WHERE predicate is the trick). `manager_id`
-- is a self-FK: a manager cannot be hard-deleted while reports point at
-- them (the §3.2 separation flow reassigns reports first). All
-- org/self/user refs are ON DELETE RESTRICT per §10 — the hard-delete
-- gate counts references before any row removal.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- business.employees.custom_fields — config-engine §4.1/§15 (F-CONFIG-3):
-- the JSONB-on-host value store for Phase-4 custom fields. Values are keyed
-- by custom_field_definitions.key (the atom's forever-reserved normalized
-- key), so uniqueness is structural inside the host row and no separate
-- custom_field_values table exists. Additive NOT NULL DEFAULT '{}' is the
-- expand-safe shape on the shared schema (`14` §3): existing rows read the
-- metadata default, new writes carry the empty object until a keyed value
-- lands. No erasure-manifest row — values die with the employee host row.

CREATE TABLE business.employees (
  tenant_id             uuid NOT NULL,
  id                    uuid NOT NULL DEFAULT gen_random_uuid(),
  -- denormalized mirror (unique lives on employments)
  employee_number       text,
  employee_number_normalized text GENERATED ALWAYS AS (upper(btrim(employee_number))) STORED,
  user_id               uuid,
  legal_entity_id       uuid,
  first_name            text NOT NULL,
  middle_name           text,
  last_name             text NOT NULL,
  preferred_name        text,
  work_email            text,
  -- identity field group (03 §9)
  personal_email        text,
  phone                 text,
  -- identity field group (03 §9)
  date_of_birth         date,
  status                text NOT NULL DEFAULT 'active',
  department_id         uuid,
  position_id           uuid,
  location_id           uuid,
  manager_id            uuid,
  work_schedule_id      uuid,
  holiday_calendar_id   uuid,
  custom_fields         jsonb NOT NULL DEFAULT '{}'::jsonb,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at             timestamptz,
  PRIMARY KEY (tenant_id, id),
  CHECK (status IN ('active', 'onLeave', 'suspended', 'separated')),
  FOREIGN KEY (tenant_id, legal_entity_id)
      REFERENCES business.legal_entities (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, department_id)
      REFERENCES business.departments (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, position_id)
      REFERENCES business.positions (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, location_id)
      REFERENCES business.locations (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, manager_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, work_schedule_id)
      REFERENCES business.work_schedules (tenant_id, id)
      ON DELETE RESTRICT,
  FOREIGN KEY (tenant_id, holiday_calendar_id)
      REFERENCES business.holiday_calendars (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employees_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employees_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employees_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT employees_user_id_actor_fkey
    FOREIGN KEY (tenant_id, user_id)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

-- spec §9: UNIQUE (tenant_id, user_id) WHERE user_id IS NOT NULL — the
-- partial link unique; the predicate binds only linked rows.
CREATE UNIQUE INDEX employees_tenant_user_id_key
  ON business.employees (tenant_id, user_id)
  WHERE user_id IS NOT NULL;
CREATE INDEX employees_tenant_manager_idx
  ON business.employees (tenant_id, manager_id);
CREATE INDEX employees_tenant_department_idx
  ON business.employees (tenant_id, department_id);
CREATE INDEX employees_tenant_employee_number_idx
  ON business.employees (tenant_id, employee_number_normalized);

ALTER TABLE business.employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.employees FORCE ROW LEVEL SECURITY;

CREATE POLICY employees_tenant_isolation ON business.employees
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.employees TO app_runtime;

-- Scope-FK ordering exception (adr/0009): user_roles is created before
-- employees, so this composite target FK cannot be declared inline in
-- 0023. It lands here, in the referencing target's create migration.
ALTER TABLE business.user_roles
  ADD CONSTRAINT user_roles_scope_manager_fkey
    FOREIGN KEY (tenant_id, scope_manager_id)
    REFERENCES business.employees (tenant_id, id)
    ON DELETE RESTRICT;
