-- 0093 · target: business · kind: DDL — expand (interim write hardening)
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
DO $$
DECLARE
  tenant uuid;
BEGIN
  FOR tenant IN SELECT id FROM catalog.tenants LOOP
    PERFORM set_config('app.current_tenant_id', tenant::text, true);
    UPDATE business.addresses
       SET city = btrim(city),
           state = upper(btrim(state)),
           postal_code = btrim(postal_code),
           country = upper(btrim(country)),
           updated_at = now()
     WHERE city IS NOT NULL
       AND state IS NOT NULL
       AND postal_code IS NOT NULL
       AND country IS NOT NULL
       AND (
         city <> btrim(city)
         OR state <> upper(btrim(state))
         OR postal_code <> btrim(postal_code)
         OR country <> upper(btrim(country))
       );
  END LOOP;
  PERFORM set_config('app.current_tenant_id', '', true);
END $$;

ALTER TABLE business.addresses
  ADD CONSTRAINT addresses_required_fields_check
  CHECK (
    city IS NOT NULL AND btrim(city) <> ''
    AND state IS NOT NULL AND btrim(state) <> ''
    AND postal_code IS NOT NULL AND btrim(postal_code) <> ''
    AND country IS NOT NULL AND btrim(country) <> ''
  ) NOT VALID;
