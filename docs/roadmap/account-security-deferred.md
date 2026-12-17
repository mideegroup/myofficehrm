# Deferred Account-Security Tasks — V1 Release Gates

<!--
status: registered — requirements captured from owner decisions 2026-12-16;
        each task must have its requirements finalized before implementation
owner: product owner
class: deferral register + release gate
depends-on: adr/0008 (email change and account recovery)
last-updated: 2026-12-16
-->

Automatic email reversal was removed (adr/0008). The victim-remediation
capabilities that replace it are **mandatory before the V1 release** —
a release without them leaves a compromised-account victim with no
recourse at all. Each item below is a separate task; nothing on this
page is in scope for the sign-in-email simplification that registered
it.

## V1 release gate — the mandatory set

1. Account Recovery via verified recovery method (task 1)
2. Administrator-assisted recovery (task 2)
3. Self-hosted operator break-glass runbook (task 5)
4. Mail + cache service integration (task 6)

## Task 1 — Account Recovery under User Profile

Users configure multiple verified recovery methods:

- Recovery email addresses (multiple).
- Recovery mobile numbers.

Rules:

- A recovery method must be verified before it is eligible for account
  recovery.
- Viewing or modifying configured recovery methods requires step-up
  authentication: password + MFA verification when MFA is configured;
  password verification only when it is not. Users who do not enroll in
  MFA accept the higher risk that a compromised password alone exposes
  their recovery options; administrator-assisted recovery is the
  fallback when an attacker abuses that window.
- Recovery methods never automatically include historical or
  original-registration email addresses.
- The original registration email is retained for audit and
  traceability, not as a permanent recovery address.

The recovery entry point:

- After multiple unsuccessful password-reset attempts, a **Recover
  Account** option appears below the Password Reset option. The exact
  failure threshold and security controls are determined when the
  feature is implemented.

The recovery flow:

1. Display the available types of configured recovery methods (email,
   mobile) without exposing the stored values — hints only.
2. The user selects a method type.
3. The user enters the complete recovery email address or mobile number.
4. The entered value must match a configured, verified,
   recovery-eligible method.
5. A verification link or one-time code is sent via the selected method.
6. Successful verification admits the user to the secure account
   recovery process.

The flow requires rate limiting, account-enumeration protection, and
audit records. The detailed recovery UI and MFA recovery rules are
finalized separately.

Implementation notes from the simplification review:

- The existing verified-recovery-email lifecycle (staged add/replace,
  verification-before-eligibility, removal, resend, step-up-gated) is
  the reuse foundation — it already implements the email-method rules
  above for a single address.
- The schema constraint `UNIQUE (platform_user_id, kind)` currently
  allows ONE recovery row; multi-method support needs schema design
  when the task lands.
- The auth event log already records reset attempts with
  success/failure — the data foundation for the unsuccessful-attempts
  threshold.
- No public recovery endpoints were built ahead of the workflow: they
  are unauthenticated oracle-shaped surfaces whose rate-limit and
  enumeration controls must be finalized first.

## Task 2 — Administrator-assisted recovery

Authority belongs to the **myOfficeHRM System Administrator** — tenant
administrators do not automatically hold power over a global Account.

Capabilities:

- Initiate secure password resets.
- Correct compromised sign-in email addresses under controlled
  conditions — recovery is incomplete if the attacker's mailbox keeps
  receiving resets.
- Reset user sign-in (sign-in email and password).
- Review potentially compromised authentication factors (MFA) — a
  password reset alone leaves an attacker-enrolled factor in place.
- Revoke all existing sessions and refresh tokens across all devices,
  including attacker sessions.

Rules:

- The administrator must verify the user's identity before initiating
  recovery (a human process control the software supports but cannot
  perform).
- Administrator permissions must be explicitly defined and enforced.
- All administrator-assisted recovery actions must be audited.
- Post-change: revoke all sessions, require fresh sign-in, record the
  security event.

## Task 3 — Manage Users administration menu

A **Manage Users** menu under the Administrator menu: assigning roles
and permissions, initiating password resets, updating sign-in email
addresses under controlled conditions, resetting user sign-in, and
other account administration functions. Not yet fully designed;
administrator permissions must be explicitly defined and enforced.

## Task 4 — Email-history review with "Not Me"

Users can review their sign-in email change history after recovery and
mark an unauthorized change as **"Not Me"** — creating an additional
audit event rather than modifying the original historical record.

Rules:

- Reuse the existing audit functionality — do NOT introduce a separate
  email-history table without first reviewing the audit design.
- Detailed requirements, including audit data retention and
  personal-data erasure, are not yet finalized.
- The original registration email is retained in audit for
  traceability — not as a recovery address.

## Task 5 — Self-hosted operator break-glass

For self-hosted deployments where the only administrator loses access,
an operator-level break-glass recovery procedure is acceptable.
Document the procedure separately, including the necessary security
controls and auditing.

## Task 6 — Mail + cache service integration

Production deployments must deliver security-critical email:
verification links, password resets, and the sign-in-email change
notifications that are the victim's only detection channel under the
post-reversal model. Capabilities required:

- Configured transactional mail delivery behind the existing
  `AuthMailer` seam (swap the provider, the flows never change).
- Security notifications must never be silently discarded in a
  supported production deployment — delivery failure must surface.
- Cache service capabilities as required by the platform.

Until this lands, the api logs a loud bootstrap warning in production
mode when the bound mailer cannot deliver.

## Task 7 — MFA policy configurability

- MFA requirements must be configurable at the application level by the
  myOfficeHRM System Administrator and at the tenant level by
  authorized tenant administrators.
- Tenant-level MFA settings take precedence over application-level
  settings; where no tenant-specific setting exists, the
  application-level policy applies.
- Extends the existing tenant `security_policies.requireMfa` /
  `allowedMfaMethods` with the application-level layer and precedence
  resolution.
- Mandatory MFA enrollment is deliberately NOT part of this work.
