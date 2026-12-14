-- 0009 · target: catalog · kind: DDL — expand
-- catalog.tenant_memberships — spec 03 §2 TenantMembership (adr/0008,
-- replaces IdentityStub): the DERIVED, REBUILDABLE Account → tenant index
-- that populates the tenant picker before any tenant context exists.
-- Never authoritative — select-tenant re-verifies the business.users
-- principal inside withTenant(). Written through the MEMBERSHIP_INDEX
-- port (catalog/) after the business commit; a reconcile job rebuilds it
-- from principals. Revoked (anonymised) principals have no row, so
-- status mirrors only the live principal states.
--
-- business_user_id is a VALUE reference to the business principal — no
-- cross-domain FK (spec 03 §12). tenant_id is a plain Tenant reference,
-- never an isolation key.
CREATE TABLE catalog.tenant_memberships (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid        NOT NULL
                   REFERENCES catalog.platform_users (id)
                   ON DELETE RESTRICT,
  tenant_id        uuid        NOT NULL
                   REFERENCES catalog.tenants (id),
  business_user_id uuid        NOT NULL, -- VALUE ref → business.users.id
  status           text        NOT NULL
                   CHECK (status IN ('invited', 'active', 'disabled')),
  last_accessed_at timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_memberships_platform_user_id_tenant_id_key
    UNIQUE (platform_user_id, tenant_id)
);

CREATE INDEX tenant_memberships_tenant_id_idx
  ON catalog.tenant_memberships (tenant_id);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.tenant_memberships TO app_runtime;
