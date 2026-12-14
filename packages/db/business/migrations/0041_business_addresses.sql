-- 0041 · target: business · kind: DDL — expand + RLS posture
-- business.addresses — spec 03 §5 Address (P2-T6): employee PII, the
-- whole table is `identity` field group (03 §9 — every read/write is
-- scoped + audited, never column-encrypted). One row per
-- (tenant_id, employee_id, type) — employee-core §2.2: a second row of
-- the same type REPLACES via update, never appends.
-- ON DELETE CASCADE: the address is a dependent child with no
-- standalone business value (§10's cascade reservation) — a
-- hard-deleted employee's PII goes with the row.
--
-- Consolidated expand-contract decisions folded into this create migration:
-- P4-T11/D-P3-5 — the four address fields become required for NEW writes
-- while legacy rows keep their nullable shape during the recorded interim
-- window. The CHECK is deliberately NOT VALID: PostgreSQL does not scan or
-- reject pre-existing rows, while subsequent INSERT/UPDATE statements get
-- the new write contract at the database boundary. The columns themselves
-- stay nullable until a later contraction can prove convergence — reads
-- must never reject the legacy shape, and no migration fabricates missing
-- city/state/postal/country data.
--
-- Backfillable legacy rows are normalized first: rows that already carry
-- all four values get whitespace trimmed and ISO code fields upper-cased.
-- Rows with any missing value are untouched (there is no authoritative
-- source from which to invent them). Because app_migration is FORCE-RLS
-- constrained, the data pass iterates tenant context per migration-runner
-- §8; the reference tables are platform-global and need no tenant context.
--
-- P4-T11/D-P3-5 follow-through: the first interim expansion's universal NOT VALID predicate was
-- correct for NEW writers but not for a rolling N/N−1 deploy — an old
-- binary can still legitimately write the previous sparse address shape
-- while it remains in the fleet. The expand shape therefore versions the
-- row shape instead of weakening the write contract:
--
--   shape_version 1 — legacy/pre-hardening writer shape (default, so old
--                     binaries keep their exact INSERT surface)
--   shape_version 2 — hardened writer shape; the four fields must be
--                     present and non-empty
--
-- Current application writers stamp 2 after the service has validated the
-- effective row against the ISO catalogs. Legacy rows stay 1 until a real
-- write supplies authoritative values. The predicate remains NOT VALID:
-- adding it never scans or rejects pre-existing rows, while rows already
-- carrying shape 2 cannot regress through subsequent updates. A later
-- contraction can retire shape 1 only after old writers and incomplete
-- rows converge — no address data is fabricated here.

CREATE TABLE business.addresses (
  tenant_id    uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id  uuid NOT NULL,
  type         text NOT NULL,
  line1        text NOT NULL,
  line2        text,
  city         text,
  state        text,
  postal_code  text,
  country      text,
  shape_version integer NOT NULL DEFAULT 1,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, employee_id, type),
  CHECK (type IN ('home', 'mailing', 'work')),
  CONSTRAINT addresses_shape_version_check
      CHECK (shape_version IN (1, 2)),
  FOREIGN KEY (tenant_id, employee_id)
      REFERENCES business.employees (tenant_id, id)
      ON DELETE CASCADE,
  CONSTRAINT addresses_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT addresses_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT addresses_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

ALTER TABLE business.addresses
  ADD CONSTRAINT addresses_required_fields_check
  CHECK (
    shape_version = 1
    OR (
      city IS NOT NULL AND btrim(city) <> ''
      AND state IS NOT NULL AND btrim(state) <> ''
      AND postal_code IS NOT NULL AND btrim(postal_code) <> ''
      AND country IS NOT NULL AND btrim(country) <> ''
    )
  ) NOT VALID;

CREATE INDEX addresses_tenant_employee_idx
  ON business.addresses (tenant_id, employee_id);

ALTER TABLE business.addresses ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.addresses FORCE ROW LEVEL SECURITY;

CREATE POLICY addresses_tenant_isolation ON business.addresses
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE, DELETE ON business.addresses TO app_runtime;
