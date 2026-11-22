# @myofficehrm/api

NestJS modular monolith — spec 02 §5 bucket layout (P0-T4).

- `src/main.ts` — bootstrap: `reflect-metadata` first, validated env config
  drives port/log level, shutdown hooks.
- `src/app.module.ts` — composition root wiring the bucket modules:
  `shared/ catalog/ platform/ studio/ hrm/ payroll/ bff/` — each an empty
  `*.module.ts` + a `README.md` quoting the AGENTS.md boundary contract it
  must obey.
- `src/shared/` — cross-cutting seams: env-validated config (`config/`),
  `X-Request-Id` interceptor (`request-id/`), canon error-envelope filter
  (`errors/`, spec 13 §5), `GET /health`.
- Canon wire types live in `@myofficehrm/contracts` — imported, never
  redefined.

Boundary rules are enforced by `eslint-plugin-boundaries` via
`tooling/eslint/api-boundaries.mjs` (wired in the root `eslint.config.mjs`).

## Scripts

```bash
pnpm -F @myofficehrm/api dev        # tsx watch src/main.ts
pnpm -F @myofficehrm/api test       # vitest run
pnpm -F @myofficehrm/api build      # tsc -p tsconfig.build.json
pnpm -F @myofficehrm/api typecheck
pnpm -F @myofficehrm/api lint
```

Non-goals for now: tenancy resolution, auth, DB access, domain endpoints —
all Phase 1+.
