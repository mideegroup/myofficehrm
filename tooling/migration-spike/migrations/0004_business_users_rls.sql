-- 0004 · target: business · kind: DDL — RLS posture
-- adr/0007 condition 1 / spec 03 §11: ENABLE + FORCE ROW LEVEL SECURITY;
-- policy tenant_id = current_setting('app.current_tenant_id', true).
-- FOR ALL + WITH CHECK: reads filter, writes check — an INSERT under the
-- wrong or missing tenant context is rejected, not just invisible.
-- tenant_id::text keeps the comparison NULL-safe (missing_ok=true
-- returns NULL when the GUC is unset → zero rows, fail-closed).
ALTER TABLE business.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE business.users FORCE ROW LEVEL SECURITY;

CREATE POLICY users_tenant_isolation ON business.users
  FOR ALL
  USING     (tenant_id::text = current_setting('app.current_tenant_id', true))
  WITH CHECK (tenant_id::text = current_setting('app.current_tenant_id', true));

-- DML only — app_runtime never owns, alters, or grants (adr/0007 cond 2).
GRANT SELECT, INSERT, UPDATE, DELETE ON business.users TO app_runtime;
