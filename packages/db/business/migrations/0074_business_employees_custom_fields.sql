-- 0074 · target: business · kind: DDL — expand
-- business.employees.custom_fields — config-engine §4.1/§15 (F-CONFIG-3):
-- the JSONB-on-host value store for Phase-4 custom fields. Values are keyed
-- by custom_field_definitions.key (the atom's forever-reserved normalized
-- key), so uniqueness is structural inside the host row and no separate
-- custom_field_values table exists. Additive NOT NULL DEFAULT '{}' is the
-- expand-safe shape on the shared schema (`14` §3): existing rows read the
-- metadata default, new writes carry the empty object until a keyed value
-- lands. No erasure-manifest row — values die with the employee host row.
ALTER TABLE business.employees
  ADD COLUMN custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb;
