-- 0008 · target: catalog · kind: DDL — expand
-- catalog.user_identities — spec 03 §2 UserIdentity (adr/0008): external
-- provider/subject links on an Account (password stays on the Account
-- row). tenant_id set = a tenant-scoped corporate identity; NULL = a
-- global identity. SCHEMA ONLY — no runtime writer until the SSO pack;
-- tenant_id is a plain Tenant reference, never an isolation key.
CREATE TABLE catalog.user_identities (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid        NOT NULL
                   REFERENCES catalog.platform_users (id)
                   ON DELETE RESTRICT,
  provider         text        NOT NULL
                   CHECK (provider IN ('oidc', 'saml')),
  subject          text        NOT NULL, -- provider-issued subject
  tenant_id        uuid
                   REFERENCES catalog.tenants (id), -- plain Tenant ref
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT user_identities_provider_subject_key UNIQUE (provider, subject)
);

CREATE INDEX user_identities_platform_user_id_idx
  ON catalog.user_identities (platform_user_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.user_identities TO app_runtime;
