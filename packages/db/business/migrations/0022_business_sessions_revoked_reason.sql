-- 0022 · target: business · kind: DDL — expand (CHECK widen only)
-- business.sessions.revoked_reason gains 'credential-change' — the
-- honest reason for session termination on password change/reset
-- (P1-T4; spec 03 §3 Session comment updated to match). Expand-only:
-- every value N-1 code can write still satisfies the widened CHECK,
-- so running old code against the new constraint is safe.
ALTER TABLE business.sessions
  DROP CONSTRAINT sessions_revoked_reason_check;

ALTER TABLE business.sessions
  ADD CONSTRAINT sessions_revoked_reason_check
  CHECK (revoked_reason IS NULL OR revoked_reason IN
    ('user-signout', 'admin-revoke', 'reuse-detected', 'expired', 'credential-change'));
