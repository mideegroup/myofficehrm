-- 0011 · target: catalog · kind: DDL — expand
-- catalog.platform_deks — spec 03 §2 PlatformDek (adr/0008): the
-- platform-scope sibling of catalog.tenant_deks. A cross-tenant secret
-- (an Account's TOTP seed) cannot be sealed under any one tenant's DEK,
-- so it is sealed under a platform DEK (purpose 'account-mfa', envelope
-- prefix `pdek1.`) wrapped by the SAME KMSProvider/KEK as tenant DEKs.
--
-- The column that may persist is `wrapped_dek` (the DEK sealed under the
-- KEK); the KEK itself is env-sealed and NEVER a row (`07` §4). Reachable
-- only through PlatformDekService in catalog/crypto — business code has
-- no import path to the platform executor. Never shredded by tenant or
-- Account erasure (every Account's ciphertext depends on it).
CREATE TABLE catalog.platform_deks (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  purpose      text        NOT NULL,  -- 'account-mfa' = Account totp_secret
  wrapped_dek  text        NOT NULL,  -- 'kek1.<iv>.<tag>.<ct>' — the ONLY
                                      -- persistable DEK form
  kek_id       text        NOT NULL,  -- provider keyId stamp; a mismatch
                                      -- against the live KEK = rotate-me
  status       text        NOT NULL
               CHECK (status IN ('active', 'retired')),
  created_at   timestamptz NOT NULL DEFAULT now(),
  rotated_at   timestamptz
);

-- Exactly one active DEK per purpose. The partial index is the claim
-- primitive: concurrent ensure-Dek writers race ON CONFLICT DO NOTHING
-- and the loser re-reads the winner's row. 'retired' rows are
-- mid-rotation stragglers decrypt may still read.
CREATE UNIQUE INDEX platform_deks_active_key
  ON catalog.platform_deks (purpose)
  WHERE status = 'active';

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.platform_deks TO app_runtime;
