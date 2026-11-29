# Drift audit — the weekly RLS/posture watchdog (runbook + explainer)

Ops doc for the `adr/0007` condition-5 mechanism (normative canon: spec
`14` §6 "weekly `pg_policies` audit"). The runnable skeleton is
`packages/db/business/src/migrate/drift.ts`; the operational layer is
`.github/workflows/drift-audit.yml` — a scheduled GitHub Actions
workflow (P1-T11).

## What the audit actually diffs

`pnpm -F @myofficehrm/db-business migrate drift` connects as
`app_migration` (the runner's own env-only credential set — cond 3) and
diffs **live** posture against the reviewed baseline in
`migrations/policy-coverage.json`, both directions:

- **Policies** — name/command/roles/USING+WITH-CHECK expressions on
  every table vs the canonical `<table>_tenant_isolation` FOR ALL →
  PUBLIC shape (policy-missing / policy-unexpected / policy-shape).
- **RLS flags** — `pg_class.relrowsecurity` + `relforcerowsecurity` vs
  the per-table baseline (tenant-scoped unless allowlisted).
- **Tables** — a baseline-enumerated catalog table or a `src/schema.ts`
  business table absent live = `table-missing` (a DROP outside the
  runner); an un-enumerated catalog table present = `table-unknown`
  (a CREATE outside the runner); `relowner ≠ app_migration` =
  `table-owner` (a hand-created table).
- **Roles** — `app_migration`/`app_runtime` must exist with
  `rolsuper=false rolbypassrls=false` (cond 2): `role-missing` /
  `role-attrs`.
- **Grants** — `app_runtime` holds exactly the expected privilege set
  per table (uniform DML, or the reviewed `grantExceptions` set — the
  append-only audit chains); `catalog.schema_migrations` stays
  owner-only (the Phase-0 review's B2 class). `grant-missing` /
  `grant-unexpected`.

What CI's `coverage` gate cannot see is what this catches: changes that
happen **between** builds — console/PSQL hand edits, a runaway script,
a well-meaning "temporary" GRANT.

## The scheduled run — where reports land

`.github/workflows/drift-audit.yml`:

- `schedule: 37 2 * * 1` weekly (Monday 02:37 UTC) + `workflow_dispatch`
  for manual/post-incident re-runs.
- Builds the fixture like the `integration` lane: `postgres:18` service
  (digest-pinned), `migrate bootstrap` → `migrate apply` →
  `migrate drift`.
- **The red run IS the alert.** GitHub notifies the workflow's
  registered actor on scheduled-run failure (the built-in notification
  path — no separate sink exists yet; wiring an external alert channel
  is a `14` §6 follow-up, not this card). The step log is the report:
  every drift item prints as `[kind] schema.object: detail`, so the
  run's failed-step view names the drifted object without opening any
  artifact. Green runs print one `drift: PASS` line with the check
  timestamp — that is the audit trail for "was posture intact on
  date X".

## What a red run means — and who fixes it

A red `drift audit` step means live posture deviates from the reviewed
baseline in at least one named object. Triage order:

1. **Read the step log** — `[kind] object: detail` per item.
2. **Classify**: is the deviation a deliberate posture change that
   landed outside the runner (a manual GRANT/DDL — investigate who/why
   via `platform_audit_logs` + DB logs), or an actual attack/incident
   (role attrs flipped, policies dropped — treat as integrity
   compromise)?
3. **Remediate at the posture layer, never at the check**: fix the live
   database back to baseline (drop the stray object / revoke the stray
   grant / recreate the dropped object via migration) **or** land the
   deviation as a reviewed migration + `policy-coverage.json` update.
   Do not silence the audit.
4. **Owner**: product owner (the repo's recorded owner convention) —
   drift triage is an ops duty of the platform surface; the fix is
   either a live-DB reconcile or a reviewed migration, both owned
   there.

## Local / manual run

```bash
# any Postgres the runner can reach; the compose install works:
docker compose up -d postgres migrate
MIGRATION_DATABASE_URL=postgresql://app_migration:app_migration@localhost:5432/myofficehrm \
  pnpm -F @myofficehrm/db-business migrate drift
```

Exit 0 = posture matches baseline; exit 1 = drift items printed. The
machine-readable form is the `DriftReport` `{ok, checkedAt, drifts[]}`
the CLI prints as text — a future external sink consumes the same
`drift()` call programmatically (the seam `drift.ts` documents).
