import { fileURLToPath } from "node:url";

import boundaries from "eslint-plugin-boundaries";

/**
 * AGENTS.md boundary rules as lint — the P0-T4 core deliverable, extended
 * by P0-T11 from `apps/api` to every app + package source tree: the
 * DB-driver ban is exactly the bug class it exists to kill in frontend /
 * package code too.
 *
 * Element types mirror the spec 02 §5 / AGENTS.md layout. Every policy
 * cites the rule it enforces; rules that can't be expressed as import
 * boundaries carry a "review-only" flag in AGENTS.md (the P0-T11 audit).
 *
 * `root-path` is pinned to the repo root so element patterns are
 * `apps/api/...` regardless of where `eslint` is invoked from (turbo runs
 * `eslint .` inside each package dir). The self-test
 * (`boundaries.test.mjs`) overrides `boundaries/root-path` to point at a
 * fixture tree and proves every denied edge actually fires.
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
  // The pattern covers ALL of apps/api (not just src/) so app-root
  // configs like vitest.config.ts are a named element, never "unknown".
  { type: "api", pattern: "apps/api" },
  // Other apps — named elements so api/packaged code reaching into them
  // via relative escapes hits a named deny, not just "unknown". Also the
  // new coverage targets for the driver/db-* bans (P0-T11).
  { type: "app-web", pattern: "apps/web" },
  {
    type: "app-storybook",
    // `.storybook/` is a dot-directory — micromatch patterns never
    // descend into it unless named explicitly (same rule as the
    // `files` glob). Trailing `/**` keeps the last segment wildcarded
    // so the plugin's file-pattern heuristic stays quiet.
    pattern: "apps/storybook{,/.storybook}/**",
  },
  // Packages as elements — gives relative escapes
  // (`../../packages/db/business/x`, which bypass the module-source bans)
  // a named element, so the matrix denies them by default instead of
  // merely flagging them "unknown".
  { type: "pkg-contracts", pattern: "packages/contracts" },
  { type: "pkg-types", pattern: "packages/types" },
  { type: "pkg-sdk", pattern: "packages/sdk" },
  { type: "pkg-studio-schemas", pattern: "packages/studio-schemas" },
  { type: "pkg-theme", pattern: "packages/theme" },
  { type: "pkg-ui", pattern: "packages/ui" },
  { type: "pkg-db-catalog", pattern: "packages/db/catalog" },
  { type: "pkg-db-business", pattern: "packages/db/business" },
  // One element type for every statutory pack — packs/lk today, more at
  // Phase 7.
  { type: "pkg-packs", pattern: "packages/packs/*" },
];

/** Domain buckets — identical rights, listed per bucket in policies below. */
const DOMAIN = ["platform", "studio", "hrm", "payroll"];
const BUCKETS = ["shared", "catalog", ...DOMAIN, "bff"];

/** Non-api apps the DB bans reach into (P0-T11). */
const FRONTEND_APPS = ["app-web", "app-storybook"];

/**
 * Every package element EXCEPT the db-* pair — the driver layer owners.
 * They may import `pg`/`drizzle-orm`; nothing else may.
 */
const PKGS_NON_DB = [
  "pkg-contracts",
  "pkg-types",
  "pkg-sdk",
  "pkg-studio-schemas",
  "pkg-theme",
  "pkg-ui",
  "pkg-packs",
];

/**
 * Closed DB-driver source set — every plausible way to reach a database
 * client/pool/ORM directly. Denied to every element except `shared/`
 * (Phase-1 executor construction) and the `db-*` packages, which own the
 * driver layer. The canon driver is `pg` + `drizzle-orm`; the set is
 * closed — adding a driver source requires updating this list
 * (AGENTS.md).
 *
 * NOTE on subpaths: entries match `module.source`, which the plugin
 * normalizes to the base package name (`drizzle-orm/pg-core` →
 * `drizzle-orm`, `pg/lib/utils` → `pg`, `@prisma/client/edge` →
 * `@prisma/client`; the subpath lands in `internalPath`). `*` not
 * crossing `/` is therefore not an evasion vector — no `/**` variants
 * needed here. The self-test pins this. (Specifier-level matching DOES
 * apply to `flag-as-external` above — hence `@myofficehrm/**` there.)
 */
const DB_DRIVER_SOURCES = [
  "pg",
  "pg-*",
  "postgres",
  "drizzle-orm*",
  "@prisma/*",
  "typeorm*",
  "kysely*",
  "knex*",
  "better-sqlite3",
  "mysql*",
];

/**
 * Phase-0 prototype packages — product code NEVER imports them
 * (AGENTS.md: spikes stay inside tooling/). They sit in their own
 * source set, NOT the driver denylist: that list deliberately exempts
 * `shared/` + `db-*` (the driver-layer owners), and the spikes must be
 * denied to those elements too — an executor built on spike code would
 * bypass every check the spikes exist to measure.
 */
const SPIKE_SOURCES = [
  "@myofficehrm/orm-spike",
  "@myofficehrm/migration-spike",
];

export default {
  // Every app + package tree — including .storybook/ config and
  // app/package-root vite/vitest configs (P0-T13): a `pg` import in
  // storybook's .storybook/ config or web's vite.config.ts fires the
  // same driver denylist as src/ code. Dot-directories need their own
  // glob — minimatch `**` never descends into `.storybook/` on its own.
  // `tooling/` stays OUT on purpose — the spikes legitimately import
  // `pg`/ORMs (that is what they exist to measure).
  files: [
    "apps/**/*.{ts,tsx}",
    "apps/**/.storybook/**/*.{ts,tsx}",
    "packages/**/*.{ts,tsx}",
  ],
  plugins: { boundaries },
  settings: {
    "boundaries/root-path": ROOT,
    "boundaries/elements": elements,
    // pnpm resolves workspace specifiers to real paths inside root-path —
    // flag them external so the module-source policies below see them.
    // `@myofficehrm/**` (not `*`): subpath exports exist —
    // `@myofficehrm/theme/index.css`, `…/vite-plugin` — and `*` cannot
    // cross `/`, so subpath imports would resolve to local elements and
    // hit the default deny (found by linting the real tree, P0-T11).
    "boundaries/flag-as-external": {
      customSourcePatterns: ["@myofficehrm/**", "myofficehrm-premium-*"],
    },
    // NodeNext ESM convention: sources import "./x.js" that lives on disk
    // as x.ts/.tsx — the TS resolver maps it using each app's tsconfig.
    "import/resolver": {
      typescript: {
        project: [
          `${ROOT}/apps/*/tsconfig.json`,
          `${ROOT}/packages/*/tsconfig.json`,
          `${ROOT}/packages/db/*/tsconfig.json`,
          `${ROOT}/packages/packs/*/tsconfig.json`,
        ],
        // Multiple projects are the point — one per app/package.
        noWarnOnMultipleProjects: true,
      },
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
        // checkInternals stays false (default): same-element imports are
        // skipped before policies run. The explicit per-bucket
        // self-allows below are kept anyway — belt+braces if
        // checkInternals ever flips, and they document the intent.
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

          // AGENTS.md structural asymmetry: `shared/` constructs the
          // tenant-scoped `withTenant()` executor from db-business; the
          // platform executor's db-catalog dependency lives in
          // `catalog/` only — no path from shared/ to db-catalog exists.
          {
            from: { element: { type: "shared" } },
            disallow: {
              to: {
                module: {
                  origin: "external",
                  source: "@myofficehrm/db-catalog",
                },
              },
            },
            message:
              "AGENTS.md boundary: the platform executor's db-catalog dependency lives in catalog/ only — shared/ constructs the tenant-scoped executor from db-business.",
          },

          // spec 03 §2/§11: catalog and business are separate schema sets
          // — the db-* packages never import each other, whether by
          // package specifier or relative escape.
          {
            from: { element: { type: "pkg-db-catalog" } },
            disallow: [
              {
                to: {
                  module: {
                    origin: "external",
                    source: "@myofficehrm/db-business",
                  },
                },
              },
              { to: { element: { type: "pkg-db-business" } } },
            ],
            message:
              "spec 03 §2/§11: catalog and business are separate schema sets — packages/db/catalog never imports packages/db/business.",
          },
          {
            from: { element: { type: "pkg-db-business" } },
            disallow: [
              {
                to: {
                  module: {
                    origin: "external",
                    source: "@myofficehrm/db-catalog",
                  },
                },
              },
              { to: { element: { type: "pkg-db-catalog" } } },
            ],
            message:
              "spec 03 §2/§11: catalog and business are separate schema sets — packages/db/business never imports packages/db/catalog.",
          },

          // AGENTS.md: domain buckets + bff use the tenant-scoped executor
          // from the shared/ registry only — no direct packages/db/*
          // imports, and bff is the thin layer: no persistence at all.
          // Same for frontend apps + every non-db package (P0-T11): web /
          // storybook / packages never touch persistence packages.
          {
            from: {
              element: {
                type: [...DOMAIN, "bff", ...FRONTEND_APPS, ...PKGS_NON_DB],
              },
            },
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
          // packages only. Default-deny for every other element: the
          // baseline external-allow would otherwise let
          // `import { Pool } from "pg"` in a domain bucket, a web
          // component, or a ui package lint clean (P0-T11 coverage).
          {
            from: {
              element: {
                type: [
                  "api",
                  "catalog",
                  ...DOMAIN,
                  "bff",
                  ...FRONTEND_APPS,
                  ...PKGS_NON_DB,
                ],
              },
            },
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

          // AGENTS.md: Phase-0 spikes are never imported by product
          // code. EVERY element — including shared/, catalog/, and the
          // db-* packages, which the driver denylist legitimately
          // exempts — which is exactly why the spikes are not entries
          // in DB_DRIVER_SOURCES.
          {
            disallow: {
              to: {
                module: {
                  origin: "external",
                  source: SPIKE_SOURCES,
                },
              },
            },
            message:
              "AGENTS.md boundary: Phase-0 spikes are never imported by product code — @myofficehrm/orm-spike + @myofficehrm/migration-spike stay inside tooling/.",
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
