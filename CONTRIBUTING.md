# Contributing to myOfficeHRM

Thanks for your interest. This codebase is built partly by AI agents —
the written rules below are what keep contributions consistent.

## Before you start (required reading)

1. `docs/spec/00-Vision-and-Constitution.md` — the constitution:
   non-negotiables, permanent non-goals, and the live decision log.
   **If you're tempted to "just decide" something differently than the
   log states — stop, raise it, and update the log first.**
2. `AGENTS.md` — boundary rules (module imports, tenancy, config).
   Violations are review blockers and are enforced by lint, not prose.
3. `docs/spec/08-Testing-and-Definition-of-Done.md` — DoD every PR must meet.

## CLA — read this first

Every external PR signs the Contributor License Agreement (`CLA.md`,
bot-enforced). This is stated plainly because
surprise CLAs breed resentment: the CLA is what keeps the commercial
dual-license model (open core + premium packages) viable. No signed CLA,
no merge.

## Dev setup

`pnpm install` → `pnpm turbo build typecheck lint` → `pnpm test` →
`pnpm format:check` — the full gate every change must pass.

Runtime: `cp .env.example .env` → `docker compose up --build` — api on
`:3000`, web on `:80`, postgres loopback-only on `127.0.0.1:5432`; the
one-shot `migrate` service bootstraps + migrates the schema before the
api starts. Postgres carries **two** schema sets (catalog + business —
see `docs/spec/03` §11) in one physical DB; that's the part every new
contributor trips on.

## Branching

`main` is protected; `development` is the integration branch. Work lands
on `feature/*`, `bugfix/*`, or `hotfix/*` branches → PR into `development`.
Protected branches are never pushed directly — enforced server-side by
GitHub branch rulesets.

## Coding standards

- TypeScript everywhere; ESLint + Prettier (shared config lands in Phase 0).
- Modular monolith — module buckets and import rules per `AGENTS.md` and
  `docs/spec/02` §5. `bff/` is controllers + DTO mapping only.
- No cross-domain table reads — contracts or events only
  (`docs/spec/05` §4).
- Repositories only in the service layer; no ORM calls in controllers.
- Configuration is declarative data — never executable JS/SQL/HTML/CSS
  (`00` §3).
- Business-schema migrations are **expand-contract only** — a breaking
  business-schema migration is a defect.

## Testing & PR requirements

- New code ships with tests per `docs/spec/08`; RLS isolation,
  tenant-resolution, field-group, and auth paths carry security tests.
- CI green once P0-T8 lands (typecheck → lint → unit → integration →
  contract → build → security/SBOM).
- PRs reference the spec section or issue they implement; user-visible
  changes get a `CHANGELOG.md` entry.

## Adding modules or config capabilities

- Modules register through the `packages/sdk` module interface — never
  by editing another domain's internals (`docs/spec/05` §4).
- Config capabilities are declarative schemas (`packages/studio-schemas`)
  selected at runtime (`docs/spec/04`).

## High-value contribution surfaces

- **Statutory packs** (`docs/spec/15`) — country payroll/leave rules as
  data + bindings, reviewed via golden vectors. The best community
  contribution surface this product has.
- **Language packs** — translations, reviewed via translation QA.

## Data policy

No real personal data in repos, seeds, fixtures, or examples — fictional
demo data only (`docs/spec/10` §8, `00` §3).

## Code of Conduct

`CODE_OF_CONDUCT.md` applies to all project spaces.
