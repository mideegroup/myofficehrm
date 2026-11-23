# @myofficehrm/eslint-config

Shared ESLint setup for the monorepo.

- `api-boundaries` — encodes the boundary rules (`shared/ catalog/
  platform/ studio/ hrm/ payroll/ bff/` buckets, DB-driver + `db-*`
  package bans, premium-package ban) from `AGENTS.md` + spec 02 §5 as
  `eslint-plugin-boundaries` element types and dependency policies.
  Wired into the root `eslint.config.mjs`; turbo runs `eslint .` per
  package and the config pins `boundaries/root-path` to the repo root so
  patterns resolve the same either way. Coverage (P0-T11):
  `apps/**/src/**` + `packages/**/src/**` — `tooling/` stays out (the
  spikes legitimately own DB drivers).

## Self-test

`boundaries.test.mjs` + `fixtures/` prove the rules actually fire: the
fixture tree has a deliberate violator for every denied edge plus clean
controls (`shared/`→`pg`, `db-*`→`pg`, web→`@myofficehrm/ui`,
same-bucket imports). `node --test` + the eslint Node API, zero new
deps — `pnpm test` / `turbo run test` runs it.

`eslint-plugin-boundaries` is pinned exact (not `^`) — deliberate: this
package IS the boundary enforcement layer, so its rule semantics must
not float. `module.source` is the base package name (subpaths land in
`internalPath`), so `source` globs need no `/**` variants — pinned by
self-test cases.

Each policy carries an AGENTS.md citation. When the boundary rules change,
update AGENTS.md and this file together — the AGENTS.md audit tags record
which rules have a lint counterpart here and which are documented
"review-only" (P0-T11).
