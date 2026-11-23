# Security Policy

## Supported Versions

Pre-1.0 — the project is in early development; only the latest state of
`development`/`main` is supported. A supported-versions table lands with
the first tagged release.

## Reporting a Vulnerability

**Do not open a public issue for security vulnerabilities.**

- Email: **security@mideegroup.com** (TODO — confirm mailbox before
  publication)
- GitHub private vulnerability reporting will be enabled at publication
  and is preferred once available.

## What to Include

- Affected version/commit and deployment mode (self-hosted / SaaS /
  dedicated)
- Reproduction steps and impact assessment
- Whether the issue implicates tenant isolation, authentication/
  authorization, field-level security, or credential/session handling
- Any suggested remediation (optional)

## Responsible Disclosure

We ask that you give us reasonable time to remediate before public
disclosure — sensitive vulnerability details are never published before
a fix is available. We commit to acknowledging reports within
**5 business days** and to keeping you informed of remediation progress.
Credit will be given in release notes unless you prefer otherwise.

## Security Boundaries

The system's trust boundaries are defined in
`docs/spec/07-Security-Privacy-and-Compliance.md`. In summary: tenant
isolation is infrastructural (shared business DB + engine-enforced
PostgreSQL RLS — `docs/adr/0007`); authorization is
server-side on every protected operation; sensitive field groups
(compensation, financial, identity, documents, notes) carry scoped
permissions and column encryption. Reports that cross tenant boundaries,
bypass authorization, or expose field-group-protected data are treated
at the highest priority.
