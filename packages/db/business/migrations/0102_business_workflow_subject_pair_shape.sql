-- 0102 · target: business · kind: DDL — expand
-- business.workflow_definitions subject-pair vocabulary widens from the
-- P5-T1 leave-only bootstrap pair to the shape contract. Pair MEMBERSHIP is
-- validated against the code-owned runtime/declarative subject registry in
-- the application write/publish/import path; keeping the membership list in
-- SQL would make every future registry subject a schema-contract migration
-- and would also make the registry-provided test subject unpersistable.
-- Dropping the narrow pair CHECK strictly expands accepted rows; the shape
-- CHECK preserves the dotted/camelCase grammars already enforced by zod.
-- 0095 declared the pair CHECK without an explicit SQL name even though the
-- Drizzle schema named it. Existing migrated databases therefore carry the
-- PostgreSQL-generated `workflow_definitions_check`; fresh/schema-driven
-- fixtures may carry the Drizzle name. Drop either spelling before adding the
-- replacement under one canonical name.
ALTER TABLE business.workflow_definitions
  DROP CONSTRAINT IF EXISTS workflow_definitions_type_subject_pair_check;

ALTER TABLE business.workflow_definitions
  DROP CONSTRAINT IF EXISTS workflow_definitions_check;

ALTER TABLE business.workflow_definitions
  ADD CONSTRAINT workflow_definitions_type_subject_shape_check
  CHECK (
    type ~ '^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$'
    AND subject_type ~ '^[a-z][A-Za-z0-9]{0,63}$'
  );
