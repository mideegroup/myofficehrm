-- vN−1 query surface — user reads (the shape repository code issues via
-- withTenant(); tenant context is already set by the harness), updated
-- for adr/0009's tenant-principal shape and uniform audit tail.
SELECT id, user_type, platform_user_id, is_visible,
       email, normalized_email, email_verified_at, display_name,
       status, failed_login_attempts, locked_until,
       last_password_change_at, mfa_enabled, last_access_at,
       rowversion, created_by, created_at, updated_by, updated_at,
       deleted_by, deleted_at
  FROM business.users
 ORDER BY normalized_email;
