-- 0002 · target: business · kind: DDL
-- business.users — spec 03 v0.5 §3: tenant_id NOT NULL, email,
-- normalizedEmail, passwordHash, displayName, status, mfaEnabled,
-- totpSecret, lastLoginAt, timestamps — unique (tenant_id,
-- normalizedEmail): uniques are tenant-scoped (spec 03 §11).
-- RLS is deliberately NOT applied here — it lands in 0004 so the fixture
-- set demonstrates a multi-step table lifecycle. Between 0002 and 0004
-- this table is exactly what the schema-policy coverage check exists to
-- catch if a deploy were cut mid-set.
CREATE TABLE business.users (
  tenant_id        uuid        NOT NULL, -- value ref to catalog.tenants —
                                         -- spec 03 §12: no cross-domain FK
  id               uuid        NOT NULL DEFAULT gen_random_uuid(),
  email            text        NOT NULL, -- display form
  normalized_email text        NOT NULL, -- uniqueness key
  password_hash    text        NOT NULL,
  display_name     text        NOT NULL,
  status           text        NOT NULL, -- invited | active | disabled
  mfa_enabled      boolean     NOT NULL DEFAULT false,
  totp_secret      text,                 -- encrypted at rest (spec 03 §9)
  last_login_at    timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  -- tenant-scoped PK leads with tenant_id: gives every business-internal
  -- FK its composite target (spec 03 §11 FK convention).
  PRIMARY KEY (tenant_id, id),
  UNIQUE (tenant_id, normalized_email)
);
