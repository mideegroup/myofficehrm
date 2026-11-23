import { fileURLToPath } from "node:url";

import boundaries from "eslint-plugin-boundaries";

/**
 * AGENTS.md boundary rules as lint — the P0-T4 core deliverable.
 *
 * Element types mirror the spec 02 §5 / AGENTS.md `apps/api/src/` buckets.
 * Every policy cites the rule it enforces; a rule that can't be expressed
 * here is flagged "review-only" in P0-T11 instead.
 *
 * `root-path` is pinned to the repo root so element patterns are
 * `apps/api/...` regardless of where `eslint` is invoked from (turbo runs
 * `eslint .` inside each package dir).
 */
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const elements = [
  // Bucket folders — spec 02 §5 layout.
  { type: "shared", pattern: "apps/api/src/shared" },
  { type: "catalog", pattern: "apps/api/src/catalog" },
  { type: "platform", pattern: "apps/api/src/platform" },
  { type: "studio", pattern: "apps/api/src/studio" },
  { type: "hrm", pattern: "apps/api/src/hrm" },
  { type: "payroll", pattern: "apps/api/src/payroll" },
  { type: "bff", pattern: "apps/api/src/bff" },
  // Composition root — main.ts / app.module.ts sit directly in src/.
  { type: "api", pattern: "apps/api/src" },
  // Packages/other apps as elements — gives relative escapes
  // (`../../packages/db/business/x`, which bypass the module-source bans)
  // a named element, so the matrix denies them by default instead of
  // merely flagging them "unknown".
  { type: "pkg-contracts", pattern: "packages/contracts" },
  { type: "pkg-types", pattern: "packages/types" },
  { type: "pkg-sdk", pattern: "packages/sdk" },
  { type: "pkg-studio-schemas", pattern: "packages/studio-schemas" },
  { type: "pkg-db-catalog", pattern: "packages/db/catalog" },
  { type: "pkg-db-business", pattern: "packages/db/business" },
  { type: "app-web", pattern: "apps/web" },
];

/** Domain buckets — identical rights, listed per bucket in policies below. */
const DOMAIN = ["platform", "studio", "hrm", "payroll"];
const BUCKETS = ["shared", "catalog", ...DOMAIN, "bff"];

/**
 * Closed DB-driver source set — every plausible way to reach a database
 * client/pool/ORM directly. Denied to every api element except `shared/`
 * (Phase-1 executor construction); the `db-*` packages own the driver
 * layer. The canon driver is `pg` + `drizzle-orm`; the set is closed —
 * adding a driver source requires updating this list (AGENTS.md).
 */
const DB_DRIVER_SOURCES = [
  "pg",
  "pg-*",
  "pg/*",
  "postgres",
  "postgres/*",
  "drizzle-orm*",
  "@prisma/*",
  "@myofficehrm/orm-spike",
  "@myofficehrm/migration-spike",
  "typeorm*",
  "kysely*",
  "knex*",
  "better-sqlite3",
  "mysql*",
];

export default {
  files: ["apps/api/src/**/*.ts"],
  plugins: { boundaries },
  settings: {
    "boundaries/root-path": ROOT,
    "boundaries/elements": elements,
    // pnpm resolves workspace specifiers to real paths inside root-path —
    // flag them external so the module-source policies below see them.
    "boundaries/flag-as-external": {
      customSourcePatterns: ["@myofficehrm/*", "myofficehrm-premium-*"],
    },
    // NodeNext ESM convention: sources import "./x.js" that lives on disk
    // as x.ts — the TS resolver maps it using this app's tsconfig.
    "import/resolver": {
      typescript: { project: `${ROOT}/apps/api/tsconfig.json` },
      node: true,
    },
  },
  rules: {
    "boundaries/dependencies": [
      "error",
      {
        // Check external + core deps too — the package bans need it.
        checkAllOrigins: true,
        // Deny local deps whose target matches no element (../.. escapes
        // into files with no bucket or package element).
        checkUnknownLocals: true,
        // Anything not explicitly allowed below is a violation.
        default: "disallow",
        policies: [
          // Baseline: packages/builtins are importable unless a later
          // policy bans them — policies are evaluated in order and the
          // last match wins, so the targeted bans come last.
          { allow: { to: { module: { origin: ["external", "core"] } } } },

          // Composition root wires every bucket — nothing else may.
          {
            from: { element: { type: "api" } },
            allow: { to: { element: { type: BUCKETS } } },
          },

          // shared/ = foundation (infra + registry): imports nothing from
          // other src buckets. The tenant-scoped `withTenant()` executor
          // is constructed here in Phase 1 — the only api element allowed
          // DB drivers (see the driver denylist below). The platform
          // executor is constructed in `catalog/` from `db-catalog` and
          // is never re-exported through `shared/` (AGENTS.md structural
          // rule).
          {
            from: { element: { type: "shared" } },
            allow: { to: { element: { type: "shared" } } },
          },

          // AGENTS.md: "catalog/ accesses the catalog DB only — via the
          // platform executor, never through `withTenant()`, never the
          // db/business package" — no sibling buckets either.
          {
            from: { element: { type: "catalog" } },
            allow: { to: { element: { type: ["catalog", "shared"] } } },
          },

          // AGENTS.md: "platform/, hrm/, payroll/, studio/ use the
          // tenant-scoped executor from the shared/ registry only" — no
          // cross-imports
          // between domain buckets (spec 05 §4: cross-domain goes via
          // contracts/events). Each bucket gets its own allow-list so
          // payroll ↛ hrm & friends stay denied.
          {
            from: { element: { type: "platform" } },
            allow: { to: { element: { type: ["platform", "shared"] } } },
          },
          {
            from: { element: { type: "studio" } },
            allow: { to: { element: { type: ["studio", "shared"] } } },
          },
          {
            from: { element: { type: "hrm" } },
            allow: { to: { element: { type: ["hrm", "shared"] } } },
          },
          {
            from: { element: { type: "payroll" } },
            allow: { to: { element: { type: ["payroll", "shared"] } } },
          },

          // AGENTS.md: "bff/ contains controllers + DTO mapping only;
          // delegates to domain modules" — thin layer: shared/ plus the
          // domain modules it delegates to. Never catalog/ (platform-
          // internal — request-time entitlement reads hit the
          // TenantSetting snapshot, spec 02 §4/§6).
          {
            from: { element: { type: "bff" } },
            allow: {
              to: { element: { type: ["bff", "shared", ...DOMAIN] } },
            },
          },

          // ── Package bans — AFTER the baseline allow so they win ──────

          // AGENTS.md: "catalog/ accesses the catalog DB only — via the
          // platform executor, never the db/business package".
          {
            from: { element: { type: "catalog" } },
            disallow: {
              to: {
                module: {
                  origin: "external",
                  source: "@myofficehrm/db-business",
                },
              },
            },
            message:
              "AGENTS.md boundary: catalog/ accesses the catalog DB via the platform executor only — business data comes through the shared/ withTenant() scoped executor.",
          },

          // AGENTS.md: domain buckets + bff use the tenant-scoped executor
          // from the shared/ registry only — no direct packages/db/*
          // imports, and bff is the thin layer: no persistence at all.
          {
            from: { element: { type: [...DOMAIN, "bff"] } },
            disallow: {
              to: {
                module: {
                  origin: "external",
                  source: "@myofficehrm/db-*",
                },
              },
            },
            message:
              "AGENTS.md boundary: DB access is obtained from the shared/ executors — never import @myofficehrm/db-* directly.",
          },

          // AGENTS.md: business code receives executors — DB drivers are
          // importable in `shared/` executor construction and the `db-*`
          // packages only. Default-deny for every other api element: the
          // baseline external-allow would otherwise let
          // `import { Pool } from "pg"` in a domain bucket lint clean.
          {
            from: { element: { type: ["api", "catalog", ...DOMAIN, "bff"] } },
            disallow: {
              to: {
                module: {
                  origin: "external",
                  source: DB_DRIVER_SOURCES,
                },
              },
            },
            message:
              "AGENTS.md boundary: DB drivers are importable in shared/ executor construction (and the db-* packages) only — application code receives executors, never drivers.",
          },

          // AGENTS.md: "premium code never lives in this repo; registered
          // via the packages/sdk module interface" (spec 02 §5 — premium
          // ships as myofficehrm-premium-* packages) — and apps/api never
          // imports apps/web.
          {
            disallow: {
              to: {
                module: {
                  origin: "external",
                  source: [
                    "myofficehrm-premium-*",
                    "@myofficehrm/premium-*",
                    "@myofficehrm/web",
                  ],
                },
              },
            },
            message:
              "AGENTS.md boundary: premium modules register via packages/sdk only, and apps/api never imports apps/web.",
          },
        ],
      },
    ],
  },
};
