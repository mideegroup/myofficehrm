-- 0024 · target: catalog · kind: DDL — expand
-- catalog.tenant_deks — adr/0007 cond 10 / spec 03 §2 TenantDek /
-- spec 07 §4: the wrapped-DEK store of the envelope-encryption layer.
--
-- Placement is catalog by canon rule (`03` §2): the rows are
-- platform-operated key material — generated, wrapped, rotated and
-- shredded by the platform under the deployment KEK — never data the
-- tenant's application logic owns. The column that may persist is
-- `wrapped_dek` (the DEK sealed under the KEK); the KEK itself is
-- env-sealed and NEVER a row (`07` §4). Catalog placement is also the
-- isolation proof: business code has no import path to the platform
-- executor, so the store is unreachable except through the provider.
--
-- `tenant_id` is a plain Tenant reference (03 §2 — catalog rows carry
-- it as a reference, never an isolation key). ON DELETE CASCADE: a
-- tenant deletion shreds its key material by construction — the
-- crypto-shred primitive of `14` §5 (cond 12) is the same DELETE this
-- FK performs.
CREATE TABLE catalog.tenant_deks (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid        NOT NULL
               REFERENCES catalog.tenants (id) ON DELETE CASCADE,
  purpose      text        NOT NULL,  -- 'fields' = the §9 sensitive-field
                                      -- DEK; leaves room for later kinds
  wrapped_dek  text        NOT NULL,  -- 'kek1.<iv>.<tag>.<ct>' — the ONLY
                                      -- persistable DEK form
  kek_id       text        NOT NULL,  -- provider keyId stamp; a mismatch
                                      -- against the live KEK = rotate-me
  status       text        NOT NULL
               CHECK (status IN ('active', 'retired')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  rotated_at   timestamptz
);

-- Exactly one active DEK per (tenant, purpose). The partial index is
-- the claim primitive: concurrent ensure-Dek writers race ON CONFLICT
-- DO NOTHING and the loser re-reads the winner's row. 'retired' rows
-- are mid-rotation stragglers — decrypt still reads them while the
-- re-encryption sweep catches up, then the sweep deletes them.
CREATE UNIQUE INDEX tenant_deks_active_key
  ON catalog.tenant_deks (tenant_id, purpose)
  WHERE status = 'active';

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.tenant_deks TO app_runtime;
