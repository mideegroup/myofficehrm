-- 0005 · target: business · kind: DATA MIGRATION (backfill)
-- Backfills email_verified_at for users who were already active when the
-- column arrived (spec 03 §3 — "null until verified").
--
-- THE cross-tenant data-migration pattern: app_migration is the table
-- owner but carries NO BYPASSRLS, and 0004 applied FORCE — so a bare
-- UPDATE would see zero rows. The migration iterates tenant context
-- explicitly: set_config('app.current_tenant_id', …, true) per tenant
-- inside the one transaction. This is the decided rule — migrations get
-- no RLS bypass; every cross-tenant step names its tenant scope.
DO $$
DECLARE
  t record;
  n bigint;
BEGIN
  FOR t IN SELECT id FROM catalog.tenants ORDER BY created_at LOOP
    PERFORM set_config('app.current_tenant_id', t.id::text, true);
    UPDATE business.users
       SET email_verified_at = created_at
     WHERE status = 'active' AND email_verified_at IS NULL;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE 'tenant %: % user(s) backfilled', t.id, n;
  END LOOP;
END $$;
