-- 0002 · target: catalog · kind: DDL — expand
-- catalog.identity_stubs — spec 03 §2 IdentityStub: derived index for
-- org discovery on the hosted tier (F7). Minimal PII — email only, no
-- credentials; rebuildable, never authoritative.
CREATE TABLE catalog.identity_stubs (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  normalized_email text        NOT NULL,
  tenant_id        uuid        NOT NULL
                   REFERENCES catalog.tenants (id), -- plain Tenant ref,
                                                   -- never an isolation key
  user_id          uuid,          -- nullable; last-known business User id.
                                  -- VALUE REFERENCE only — spec 03 §12:
                                  -- no cross-domain FKs
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (normalized_email, tenant_id) -- uniqueness stays email+tenant,
                                      -- never userId (spec 03 §2)
);

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.identity_stubs TO app_runtime;
