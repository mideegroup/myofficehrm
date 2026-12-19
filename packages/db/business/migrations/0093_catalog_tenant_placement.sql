-- 0093 · target: catalog · kind: DDL — expand
-- catalog.tenants placement metadata (adr/0010): the dedicated tier is a
-- logical routing key, never a connection string in the database. The
-- constant defaults keep every existing tenant on the shared default cluster;
-- per-cluster migration iteration remains deferred, so non-default keys are
-- runtime-refused until that follow-up lands.
ALTER TABLE catalog.tenants
  ADD COLUMN isolation_tier text NOT NULL DEFAULT 'shared',
  ADD COLUMN db_cluster_key text NOT NULL DEFAULT 'default';

ALTER TABLE catalog.tenants
  ADD CONSTRAINT tenants_isolation_tier_check
  CHECK (isolation_tier IN ('shared', 'dedicated'));
