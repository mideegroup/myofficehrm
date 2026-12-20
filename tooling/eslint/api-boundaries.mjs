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

/**
 * File globs for the symbol-level bans below — mirrors the element
 * patterns so the same shapes hold in the self-test fixture tree.
 */
const DOMAIN_FILES =
  "apps/api/src/{platform,studio,hrm,payroll,bff}/**/*.{ts,tsx}";
const API_ROOT_FILES = ["apps/api/src/*.{ts,tsx}", "apps/api/*.{ts,tsx}"];
const SHARED_FILES = "apps/api/src/shared/**/*.{ts,tsx}";
const SHARED_DB_FILES = "apps/api/src/shared/db/**/*.{ts,tsx}";
const CATALOG_FILES = "apps/api/src/catalog/**/*.{ts,tsx}";
const NON_API_FILES = [
  "apps/web/**/*.{ts,tsx}",
  "apps/storybook{,/.storybook}/**/*.{ts,tsx}",
  "packages/**/*.{ts,tsx}",
];

/**
 * Symbol-level export bans (P1-T2) — the AGENTS.md "symbol-export gap"
 * follow-up, closed now that the executor/pool export names are stable.
 * The element matrix sees files, not export names: `hrm → shared/` is
 * an allowed edge, so `import { getRuntimePool } from "../shared/db/
 * runtime-pool.js"` would lint clean on the matrix alone — the raw pool
 * would ride an allowed path into business code. `no-restricted-imports`
 * `importNames` denies the NAMES wherever a path exists.
 *
 * The names are the construction-seam vocabulary (adr/0004):
 *  - RAW_POOL_SEAM — the deployment's `pg.Pool` registry; importable in
 *    `shared/` + `catalog/` executor construction only.
 *  - EXECUTOR_FACTORIES / EXECUTOR_PROVIDERS — repositories receive the
 *    constructed executor via DI, never a factory or provider object.
 *  - PLATFORM_EXECUTOR_SYMBOLS — constructed in `catalog/`, never
 *    re-exported through `shared/`; business code has no path to it.
 *  - TENANT_EXECUTOR_INTERNALS — `catalog/` never goes through
 *    `withTenant()` (the mirror of the platform-executor rule).
 *  - RESOLUTION_INTERNALS — resolution runs once in middleware; domain
 *    code consumes the ambient `TenantContext`, never re-resolves.
 *
 * What stays importable is the contract: `TENANT_EXECUTOR` +
 * `TenantExecutor`/`BusinessTx` for DI and tx typing, `TenantContext` +
 * `TenantContextValue` for ambient context + job re-establishment.
 */
const RAW_POOL_SEAM = ["getRuntimePool", "closeRuntimePools"];
const EXECUTOR_FACTORIES = ["createTenantExecutor", "createPlatformExecutor"];
const EXECUTOR_PROVIDERS = [
  "tenantExecutorProvider",
  "platformExecutorProvider",
];
const PLATFORM_EXECUTOR_SYMBOLS = [
  "PLATFORM_EXECUTOR",
  "PlatformExecutor",
  "PlatformDb",
  "PlatformTx",
];
const TENANT_EXECUTOR_INTERNALS = [
  "TENANT_EXECUTOR",
  "TenantExecutor",
  "BusinessTx",
  "BusinessDb",
  "tenantExecutorProvider",
  "createTenantExecutor",
];
const RESOLUTION_INTERNALS = [
  "TenantResolver",
  "TENANT_DIRECTORY",
  "TenantDirectory",
  "TenantUnresolvedError",
  "TENANT_UNRESOLVED_CODE",
];
const TENANT_PLACEMENT_INTERNALS = [
  "BusinessPoolRegistry",
  "BusinessPoolRegistryDependencies",
  "TenantDbResolver",
  "RoutingTenantExecutor",
  "TenantPlacementError",
  "TenantPlacement",
  "DEFAULT_BUSINESS_CLUSTER_KEY",
  "TENANT_PLACEMENT_CACHE_TTL_MS",
];

const SEAM_BAN_MESSAGE =
  "AGENTS.md boundary: the raw pool and executor factories never leave the shared//catalog/ construction seams — repositories receive executors via DI (TENANT_EXECUTOR token), never a pool or a factory.";
const PLATFORM_BAN_MESSAGE =
  "AGENTS.md boundary: the platform executor is constructed in catalog/ and never re-exported through shared/ — business code uses withTenant() only; no import path exists.";
const CATALOG_TENANT_BAN_MESSAGE =
  "AGENTS.md boundary: catalog/ never goes through withTenant() — catalog data is read via the platform executor only (spec 03 §11 structural asymmetry).";
const RESOLUTION_BAN_MESSAGE =
  "AGENTS.md boundary: tenant resolution runs once in middleware — domain code consumes the ambient TenantContext, never re-resolves.";
const PLACEMENT_BAN_MESSAGE =
  "adr/0010 boundary: tenant-placement routing internals are confined to shared/db — consumers receive only the unchanged TENANT_EXECUTOR contract.";

/**
 * `importNames` misses namespace imports (`import * as seam`) and `export
 * *` smuggles, so the seam MODULES are also denied by specifier outside
 * their file scope — a bucket has zero legitimate reasons to import
 * runtime-pool.js / platform-executor.js / tenant-executor.js at all.
 *
 * NOTE on flat-config merging: multiple matching config entries REPLACE
 * a rule's options rather than merging them — so each file scope below
 * gets ONE `no-restricted-imports` entry carrying its full pattern set.
 */
const poolSpecifierBan = {
  group: ["**/db/runtime-pool", "**/db/runtime-pool.js"],
  message: SEAM_BAN_MESSAGE,
};
const seamNamesBan = {
  group: ["**"],
  importNames: [...RAW_POOL_SEAM, ...EXECUTOR_FACTORIES, ...EXECUTOR_PROVIDERS],
  message: SEAM_BAN_MESSAGE,
};
const platformSpecifierBan = {
  group: ["**/platform-executor", "**/platform-executor.js"],
  message: PLATFORM_BAN_MESSAGE,
};
const platformNamesBan = {
  group: ["**"],
  importNames: [
    ...PLATFORM_EXECUTOR_SYMBOLS,
    "platformExecutorProvider",
    "createPlatformExecutor",
  ],
  message: PLATFORM_BAN_MESSAGE,
};
const placementSpecifierBans = [
  {
    group: ["**/db/business-pool-registry", "**/db/business-pool-registry.js"],
    message: PLACEMENT_BAN_MESSAGE,
  },
  {
    group: ["**/db/tenant-db-resolver", "**/db/tenant-db-resolver.js"],
    message: PLACEMENT_BAN_MESSAGE,
  },
  {
    group: [
      "**/db/routing-tenant-executor",
      "**/db/routing-tenant-executor.js",
    ],
    message: PLACEMENT_BAN_MESSAGE,
  },
  {
    group: ["**/db/tenant-placement", "**/db/tenant-placement.js"],
    message: PLACEMENT_BAN_MESSAGE,
  },
];
const placementNamesBan = {
  group: ["**"],
  importNames: TENANT_PLACEMENT_INTERNALS,
  message: PLACEMENT_BAN_MESSAGE,
};

const boundariesConfig = {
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

          // 00 §6 D18: the Money wire helpers live in contracts and
          // convert to/from the domain type — types never imports
          // contracts; domain primitives do not know the wire. The
          // allowed direction (contracts → types) rides the baseline
          // external allow like every other workspace dep.
          {
            from: { element: { type: "pkg-types" } },
            disallow: [
              {
                to: {
                  module: {
                    origin: "external",
                    source: "@myofficehrm/contracts",
                  },
                },
              },
              { to: { element: { type: "pkg-contracts" } } },
            ],
            message:
              "00 §6 D18: packages/types never imports contracts — domain primitives do not know the wire; wire helpers live in packages/contracts and convert to/from the domain Money.",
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

export default [
  boundariesConfig,

  // Domain buckets + bff: everything except the DI contract
  // (TENANT_EXECUTOR + tx types + TenantContext stays importable).
  {
    files: [DOMAIN_FILES],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            poolSpecifierBan,
            seamNamesBan,
            platformSpecifierBan,
            platformNamesBan,
            ...placementSpecifierBans,
            placementNamesBan,
            {
              group: ["**"],
              importNames: [
                ...RESOLUTION_INTERNALS,
                "TenantResolutionMiddleware",
              ],
              message: RESOLUTION_BAN_MESSAGE,
            },
          ],
        },
      ],
    },
  },

  // Api composition root (main.ts / app.module / root configs): wires
  // modules, never a seam — TenantResolutionMiddleware stays importable
  // here (consumer.apply), the rest of the seam vocabulary does not.
  {
    files: API_ROOT_FILES,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            poolSpecifierBan,
            seamNamesBan,
            platformSpecifierBan,
            platformNamesBan,
            ...placementSpecifierBans,
            placementNamesBan,
            {
              group: ["**"],
              importNames: RESOLUTION_INTERNALS,
              message: RESOLUTION_BAN_MESSAGE,
            },
          ],
        },
      ],
    },
  },

  // shared/: the never-re-exported clause — the platform executor must
  // not pass through it, by name or by specifier. Placement routing
  // internals are likewise confined to shared/db (adr/0010).
  {
    files: [SHARED_FILES],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            platformSpecifierBan,
            platformNamesBan,
            ...placementSpecifierBans,
            placementNamesBan,
          ],
        },
      ],
    },
  },

  // shared/db/ is the one construction seam where the routing internals
  // may meet. Flat-config rule replacement means this narrower entry must
  // restate the platform-executor bans while deliberately omitting the
  // placement bans — the public surface stays tenant-executor.ts.
  {
    files: [SHARED_DB_FILES],
    rules: {
      "no-restricted-imports": [
        "error",
        { patterns: [platformSpecifierBan, platformNamesBan] },
      ],
    },
  },

  // catalog/: never through withTenant() — the shared/ re-export path
  // (catalog → shared is matrix-allowed) must not carry these names.
  {
    files: [CATALOG_FILES],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/db/tenant-executor", "**/db/tenant-executor.js"],
              message: CATALOG_TENANT_BAN_MESSAGE,
            },
            {
              group: ["**"],
              importNames: TENANT_EXECUTOR_INTERNALS,
              message: CATALOG_TENANT_BAN_MESSAGE,
            },
            ...placementSpecifierBans,
            placementNamesBan,
          ],
        },
      ],
    },
  },

  // Frontend apps + all packages: the seam module specifiers are denied
  // wherever a relative escape could reach them. importNames is NOT used
  // here — packages legitimately `export *`/`import *` (index barrels,
  // radix primitives), and a star import reports every banned name as
  // potentially carried; the element matrix already denies every
  // package→api escape, so the specifier bans are belt+braces, not a
  // coverage loss.
  {
    files: NON_API_FILES,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            poolSpecifierBan,
            platformSpecifierBan,
            ...placementSpecifierBans,
          ],
        },
      ],
    },
  },
];
