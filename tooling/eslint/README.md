# @myofficehrm/eslint-config

Shared ESLint setup for the monorepo.

- `api-boundaries` — encodes the `apps/api` bucket boundaries
  (`shared/ catalog/ platform/ studio/ hrm/ payroll/ bff/`) from
  `AGENTS.md` + spec 02 §5 as `eslint-plugin-boundaries` element types and
  dependency policies. Wired into the root `eslint.config.mjs`; turbo runs
  `eslint .` per package and the config pins `boundaries/root-path` to the
  repo root so patterns resolve the same either way.

Each policy carries an AGENTS.md citation. When the boundary rules change,
update AGENTS.md and this file together — P0-T11 audits that every
normative rule has a lint counterpart or a documented "review-only" flag.
