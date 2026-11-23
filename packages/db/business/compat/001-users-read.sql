-- vN−1 query surface — user reads (the shape repository code issues via
-- withTenant(); tenant context is already set by the harness).
-- This file set is the Phase-1 identity baseline: it becomes the real
-- N−1 surface when the first contract-affecting expand lands.
SELECT id, email, normalized_email, email_verified_at, display_name,
       status, failed_login_attempts, locked_until,
       last_password_change_at, mfa_enabled, last_login_at,
       created_at, updated_at, deleted_at
  FROM business.users
 ORDER BY normalized_email;
