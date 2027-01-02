-- 0094 · target: business · kind: DDL — expand + RLS posture
-- business.lookup_data_lists / business.lookup_data_values — D27's
-- bounded tenant Lookup Data model (03 §8): simple non-sensitive
-- selection configuration behind the platform contracts. Codes and
-- labels normalize through the tenant-catalog rule — ASCII punctuation →
-- space, JavaScript `\s` whitespace collapse, trim, lower. The regexes
-- enumerate both classes explicitly: PostgreSQL's locale-sensitive
-- `[[:punct:]]` and `\s` classes must not diverge from the application
-- mirror. Unlike those search catalogs,
-- the normalized namespace is reserved FOREVER across active, inactive,
-- and archived rows: both uniques are full, never partial. Runtime holds
-- SELECT, INSERT, UPDATE only — there is no delete surface.
CREATE TABLE business.lookup_data_lists (
  tenant_id               uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  code                    text NOT NULL,
  code_normalized         text GENERATED ALWAYS AS (
      lower(btrim(regexp_replace(regexp_replace(code, '[!-/:-@\[-`{-~]+', ' ', 'g'), U&'[\0009\000A\000B\000C\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g')))
    ) STORED,
  name                    text NOT NULL,
  description             text,
  module                  text,
  child_code              text,
  is_builtin              boolean NOT NULL DEFAULT false,
  idempotency_key         text,
  idempotency_fingerprint text,
  active                  boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at               timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, code_normalized),
  CHECK (code ~ '^[A-Z][A-Z0-9]*(_[A-Z0-9]+)*$' AND char_length(code) <= 100),
  CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 100),
  CONSTRAINT lookup_data_lists_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT lookup_data_lists_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT lookup_data_lists_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE UNIQUE INDEX lookup_data_lists_tenant_idempotency_key
  ON business.lookup_data_lists (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX lookup_data_lists_tenant_module_idx
  ON business.lookup_data_lists (tenant_id, module);

ALTER TABLE business.lookup_data_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.lookup_data_lists FORCE ROW LEVEL SECURITY;

CREATE POLICY lookup_data_lists_tenant_isolation
  ON business.lookup_data_lists
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON business.lookup_data_lists TO app_runtime;
REVOKE DELETE ON business.lookup_data_lists FROM app_runtime;

CREATE TABLE business.lookup_data_values (
  tenant_id               uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  list_id                 uuid NOT NULL,
  label                   text NOT NULL,
  label_normalized        text GENERATED ALWAYS AS (
      lower(btrim(regexp_replace(regexp_replace(label, '[!-/:-@\[-`{-~]+', ' ', 'g'), U&'[\0009\000A\000B\000C\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g')))
    ) STORED,
  -- Nullable by design: only active rows own a dense server-assigned rank
  -- (1..count(active)); inactive/archived rows carry NULL. Contiguity is a
  -- service invariant under the parent-list row lock, not a database CHECK.
  position                integer,
  is_seeded               boolean NOT NULL DEFAULT false,
  idempotency_key         text,
  idempotency_fingerprint text,
  active                  boolean NOT NULL DEFAULT true,
  rowversion   bigint      NOT NULL DEFAULT 1,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   uuid,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  deleted_by   uuid,
  deleted_at   timestamptz,
  purged_at               timestamptz,
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, list_id, label_normalized),
  CHECK (label = btrim(label) AND char_length(label) BETWEEN 1 AND 100),
  CONSTRAINT lookup_data_values_position_positive_check
    CHECK (position IS NULL OR position > 0),
  FOREIGN KEY (tenant_id, list_id)
      REFERENCES business.lookup_data_lists (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT lookup_data_values_created_by_actor_fkey
    FOREIGN KEY (tenant_id, created_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT lookup_data_values_updated_by_actor_fkey
    FOREIGN KEY (tenant_id, updated_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT,
  CONSTRAINT lookup_data_values_deleted_by_actor_fkey
    FOREIGN KEY (tenant_id, deleted_by)
      REFERENCES business.users (tenant_id, id)
      ON DELETE RESTRICT
);

CREATE UNIQUE INDEX lookup_data_values_tenant_idempotency_key
  ON business.lookup_data_values (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX lookup_data_values_tenant_list_position_idx
  ON business.lookup_data_values (tenant_id, list_id, position, label, id);

ALTER TABLE business.lookup_data_values ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.lookup_data_values FORCE ROW LEVEL SECURITY;

CREATE POLICY lookup_data_values_tenant_isolation
  ON business.lookup_data_values
  FOR ALL TO PUBLIC
  USING     (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON business.lookup_data_values TO app_runtime;
REVOKE DELETE ON business.lookup_data_values FROM app_runtime;
