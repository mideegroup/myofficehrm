-- vN−1 query surface — principal reads (the shape repository code issues
-- via withTenant(); tenant context is already set by the harness), in
-- adr/0009's tenant-principal shape with the uniform audit tail.
-- Credentials are not principal columns (adr/0008 — the catalog Account
-- owns them).
SELECT id, user_type, platform_user_id, is_visible,
       email, normalized_email, display_name, status, last_access_at,
       rowversion, created_by, created_at, updated_by, updated_at,
       deleted_by, deleted_at
  FROM business.users
 ORDER BY normalized_email;

-- select-tenant's authoritative principal read (by Account value ref).
SELECT id, user_type, status, email, display_name
  FROM business.users
 WHERE platform_user_id IS NOT NULL
   AND status = 'active'
   AND user_type IN ('user', 'support');
