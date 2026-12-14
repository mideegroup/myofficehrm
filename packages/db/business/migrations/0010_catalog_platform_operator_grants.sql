-- 0010 · target: catalog · kind: DDL — expand
-- catalog.platform_operator_grants — spec 03 §2 PlatformOperatorGrant
-- (adr/0008): operator authority is a GRANT, never implied by having an
-- Account. One live grant per (account, role); revocation stamps
-- revoked_at and frees the partial unique for a later re-grant.
-- granted_by is a VALUE reference to the granting Account (catalog
-- convention: no actor FKs).
CREATE TABLE catalog.platform_operator_grants (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  platform_user_id uuid        NOT NULL
                   REFERENCES catalog.platform_users (id)
                   ON DELETE RESTRICT,
  role             text        NOT NULL
                   CHECK (role IN ('operator', 'support')),
  granted_at       timestamptz NOT NULL DEFAULT now(),
  granted_by       uuid,                 -- VALUE ref → catalog.platform_users.id
  revoked_at       timestamptz,          -- null while live
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX platform_operator_grants_live_key
  ON catalog.platform_operator_grants (platform_user_id, role)
  WHERE revoked_at IS NULL;

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.platform_operator_grants TO app_runtime;
