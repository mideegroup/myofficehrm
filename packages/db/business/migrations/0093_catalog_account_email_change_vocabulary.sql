-- 0093 · target: catalog · kind: DDL — expand
-- PR-D vocabulary widening (adr/0008 "Email change and account
-- recovery") as a forward-only step: 0005/0012 stay byte-immutable for
-- databases that already applied them (the runner's ledger checksum
-- gate rejects post-apply edits), and this step widens both CHECKs in
-- place — strictly additive, so every existing row satisfies the new
-- constraint and expand-contract holds.
--
--   · account_tokens.type        += 'emailChangeRevoke' — RESERVED,
--     dormant vocabulary: the reversal design was removed before
--     release (adr/0008) and no writer or consumer exists. It stays in
--     the CHECK because constraints move forward-only — a contraction
--     would buy nothing pre-release.
--   · account_auth_events.event_type += the email-change/recovery
--     telemetry types ('email-change-request', 'email-change',
--     'recovery-email-add', 'recovery-email-remove') plus the dormant
--     'email-change-revoke' (reserved — same removal; no writer
--     exists).
ALTER TABLE catalog.account_tokens
  DROP CONSTRAINT account_tokens_type_check,
  ADD CONSTRAINT account_tokens_type_check
    CHECK (type IN ('passwordReset', 'emailVerify', 'emailChange', 'emailChangeRevoke'));

ALTER TABLE catalog.account_auth_events
  DROP CONSTRAINT account_auth_events_event_type_check,
  ADD CONSTRAINT account_auth_events_event_type_check
    CHECK (event_type IN (
      'login', 'logout', 'lockout',
      'mfa-challenge', 'mfa-verify', 'mfa-enroll',
      'mfa-confirm', 'mfa-disable', 'recovery-code',
      'token-refresh', 'password-change',
      'password-reset-request', 'password-reset',
      'email-verify-request', 'email-verify',
      'email-change-request', 'email-change',
      'email-change-revoke', 'recovery-email-add',
      'recovery-email-remove',
      'invite-accept', 'select-tenant'));
