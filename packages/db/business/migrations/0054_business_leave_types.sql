-- 0054 · target: business · kind: DDL — expand + RLS posture
-- business.leave_types — spec modules/leave §2 LeaveType (P3-T1): the
-- tenant's leave catalog — a system-seeded starter set (§2.1) +
-- tenant-authored rows carrying behavior config (`paid`,
-- `requires_attachment`, `allow_half_day`, `allow_negative_balance`,
-- `color`), not a curatable string domain. `code` is a §10-reserved
-- business code — normalized (upper+trim) via the generated
-- `code_normalized` column and held UNIQUE FOREVER across the
-- visibility lifecycle (§2.1/§10: an archived type still reserves its
-- code — the unique is deliberately NOT partial, no restore can ever
-- collide).
--
-- `unit` is the F-LEAVE-1 denomination point (§2.2): a type's balances
-- are denominated in exactly ONE unit — `day` or `hour` — so
-- `leave_balances.entitled/taken/pending` stay verifiable against the
-- `03` §12 materialization invariant. NOT NULL DEFAULT 'day' keeps the
-- amendment expand-contract.
--
-- §14's posture: `active` lives ONLY here in the module — the sole
-- reference entity; policy/request/balance domain state is
-- windows/status/derived, never a boolean flag. `active=false`
-- (deactivate or archive) blocks NEW references; existing
-- balances/requests stay valid history (§2.1).
--
-- `color` is `#rrggbb` display metadata — a renderer hint for
-- calendars, never an authorization input (the CHECK binds the hex
-- form so drift can't enter at the write). `paid` is the `05` §4
-- Leave→Payroll plug: `paid=false` marks the type's approved leave as
-- deduction-input material for the payroll run that consumes it later
-- (the flag is the seam — no deduction writes this phase).
CREATE TABLE business.leave_types (
  tenant_id              uuid NOT NULL,
  id                     uuid NOT NULL DEFAULT gen_random_uuid(),
  code                   text NOT NULL,
  code_normalized        text GENERATED ALWAYS AS (upper(btrim(code))) STORED,
  name                   text NOT NULL,
  paid                   boolean NOT NULL DEFAULT true,
  color                  text,
  requires_attachment    boolean NOT NULL DEFAULT false,
  allow_half_day         boolean NOT NULL DEFAULT false,
  allow_negative_balance boolean NOT NULL DEFAULT false,
  unit                   text NOT NULL DEFAULT 'day',
  active                 boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at              timestamptz,
  PRIMARY KEY (tenant_id, id),
  -- §2.1 + §10: the code is reserved FOREVER — archived/purged rows
    -- still hold it (NOT a partial unique).
    UNIQUE (tenant_id, code_normalized),
  CHECK (unit IN ('day', 'hour')),
  CHECK (color IS NULL OR color ~ '^#[0-9a-fA-F]{6}$'),
  CONSTRAINT leave_types_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_types_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT leave_types_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.leave_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.leave_types FORCE ROW LEVEL SECURITY;

CREATE POLICY leave_types_tenant_isolation ON business.leave_types
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.leave_types TO app_runtime;
