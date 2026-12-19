/**
 * Lint self-test (P0-T11, extended P0-T13) — proves api-boundaries.mjs
 * actually fires, and that each edge fires for the EXPECTED reason.
 *
 * Runs the production config against `fixtures/`, a miniature tree with
 * deliberate violators + clean controls. Built-in `node --test` + the
 * eslint Node API — zero new dependencies. `boundaries/root-path` is a
 * runtime-overridable settings key, so no production-code refactor is
 * needed: overrideConfig repoints it (and the TS resolver) at fixtures/.
 *
 * Assertion style: a violation is only proof if the right policy fired.
 * Explicit `disallow` policies carry an authored message — the regex
 * pins WHICH one (the db-* ban, the driver denylist, the spike ban…
 * all have distinct text). Matrix edges have no custom message, so the
 * assertion pins the generated default-deny text naming BOTH element
 * types — an edge that fires for the wrong reason fails the test.
 *
 * Run: `pnpm -F @myofficehrm/eslint-config test` (turbo `test` picks it
 * up).
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ESLint } from "eslint";

import apiBoundaries from "./api-boundaries.mjs";

const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));

const eslint = new ESLint({
  cwd: FIXTURES,
  // Hermetic: the repo's own eslint.config.mjs must not load (it would
  // pull tseslint + ignore patterns that exclude fixtures).
  overrideConfigFile: true,
  baseConfig: apiBoundaries,
  overrideConfig: {
    settings: {
      "boundaries/root-path": FIXTURES,
      // Hermetic resolver anchor — the real config points at the product
      // tsconfigs; fixtures ship their own bundler-resolution tsconfig.
      "import/resolver": {
        typescript: { project: `${FIXTURES}tsconfig.json` },
        node: true,
      },
    },
  },
});

/** Lint one fixture file (cwd-relative) → all messages, fatal-free. */
const lintFile = async (file) => {
  const [result] = await eslint.lintFiles([file]);
  const fatal = result.messages.find((m) => m.fatal);
  assert.equal(fatal, undefined, `parse error in ${file}: ${fatal?.message}`);
  return result.messages;
};

const boundaryErrors = (messages) =>
  messages.filter((m) => m.ruleId === "boundaries/dependencies");
const importErrors = (messages) =>
  messages.filter((m) => m.ruleId === "no-restricted-imports");

// Distinctive substring of each DISALLOW policy's authored message —
// the assertion pins the policy, not just "some boundary error".
const POLICY = {
  drivers: /DB drivers are importable in shared\/ executor construction/,
  dbStar: /never import @myofficehrm\/db-\* directly/,
  catalogDbBusiness:
    /catalog\/ accesses the catalog DB via the platform executor only/,
  schemaSetSplit: /separate schema sets — packages\/db\//,
  typesNoContracts: /packages\/types never imports contracts/,
  sharedDbCatalog: /db-catalog dependency lives in catalog\/ only/,
  spikes: /Phase-0 spikes are never imported by product code/,
  premium: /premium modules register via packages\/sdk only/,
};

// Default-deny edges produce generated text naming both types — the
// assertion pins the exact from→to pair that must be refused.
const noPolicy = (from, to) =>
  new RegExp(
    `no policy allowing dependencies from elements of type "${from}" to elements of type "${to}"`,
  );

// Symbol bans (P1-T2) — the no-restricted-imports messages from
// api-boundaries.mjs. Each pins the ban that must fire; a name that
// slips through an allowed element edge fails the test.
const SYMBOL = {
  seam: /raw pool and executor factories never leave/,
  platform:
    /platform executor is constructed in catalog\/ and never re-exported/,
  catalogTenant: /catalog\/ never goes through withTenant\(\)/,
  resolution: /resolution runs once in middleware/,
  placement: /tenant-placement routing internals are confined to shared\/db/,
};

const expectViolation = async (file, expected) => {
  const errors = boundaryErrors(await lintFile(file));
  assert.ok(
    errors.length > 0,
    `expected boundaries/dependencies error in ${file}, got none`,
  );
  assert.ok(
    errors.some((m) => expected.test(m.message)),
    `expected policy ${expected} in ${file}, got:\n  ${errors
      .map((m) => m.message)
      .join("\n  ")}`,
  );
};

const expectSymbolViolation = async (file, expected) => {
  const errors = importErrors(await lintFile(file));
  assert.ok(
    errors.length > 0,
    `expected no-restricted-imports error in ${file}, got none`,
  );
  assert.ok(
    errors.some((m) => expected.test(m.message)),
    `expected symbol ban ${expected} in ${file}, got:\n  ${errors
      .map((m) => m.message)
      .join("\n  ")}`,
  );
};

const expectClean = async (file) => {
  const messages = await lintFile(file);
  assert.deepEqual(
    [...boundaryErrors(messages), ...importErrors(messages)],
    [],
    `expected no boundary/import errors in ${file}`,
  );
};

// ── Violators — every denied edge must light up for the right reason ──

test("payroll ↛ hrm internals (element matrix default-deny)", () =>
  expectViolation("apps/api/src/payroll/x.ts", noPolicy("payroll", "hrm")));

test("domain bucket ↛ DB driver `pg` (driver denylist)", () =>
  expectViolation("apps/api/src/platform/x.ts", POLICY.drivers));

// Subpath specifiers cannot evade the bans: module.source is the BASE
// package name — `drizzle-orm/pg-core` → `drizzle-orm`, `pg/lib/utils`
// → `pg`, `@myofficehrm/db-business/x` → `@myofficehrm/db-business`
// (the plugin splits the remainder into `internalPath`). These pin the
// normalization so a plugin change can't silently reopen them.
test("domain bucket ↛ `drizzle-orm/pg-core` (subpath → base source)", () =>
  expectViolation("apps/api/src/platform/subpath.ts", POLICY.drivers));

test("domain bucket ↛ `pg/lib/utils` (subpath → base source)", () =>
  expectViolation("apps/api/src/hrm/pg-subpath.ts", POLICY.drivers));

test("app-web ↛ `@myofficehrm/db-business/<sub>` (subpath → base)", () =>
  expectViolation("apps/web/src/db-subpath.ts", POLICY.dbStar));

test("domain bucket ↛ `myofficehrm-premium-foo/sub` (subpath → base)", () =>
  expectViolation("apps/api/src/hrm/premium.ts", POLICY.premium));

test("catalog ↛ @myofficehrm/db-business (catalog/business split)", () =>
  expectViolation("apps/api/src/catalog/x.ts", POLICY.catalogDbBusiness));

test("hrm ↛ relative escape into apps/web (default-deny)", () =>
  expectViolation("apps/api/src/hrm/escape.ts", noPolicy("hrm", "app-web")));

test("bff ↛ catalog internals (element matrix default-deny)", () =>
  expectViolation("apps/api/src/bff/x.ts", noPolicy("bff", "catalog")));

test("app-web ↛ relative escape into packages (default-deny)", () =>
  expectViolation(
    "apps/web/src/pkg-escape.ts",
    noPolicy("app-web", "pkg-theme"),
  ));

test("app-web ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("apps/web/src/web.ts", POLICY.drivers));

test("app-storybook ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("apps/storybook/src/preview.ts", POLICY.drivers));

test("app-storybook ↛ DB driver `pg` in .storybook/ config (files glob covers dot-dirs)", () =>
  expectViolation("apps/storybook/.storybook/preview.ts", POLICY.drivers));

test("pkg-types ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("packages/types/src/x.ts", POLICY.drivers));

test("pkg-theme ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("packages/theme/src/x.ts", POLICY.drivers));

test("pkg-packs ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("packages/packs/lk/src/x.ts", POLICY.drivers));

test("pkg-db-catalog ↛ @myofficehrm/db-business (schema-set split)", () =>
  expectViolation("packages/db/catalog/src/x.ts", POLICY.schemaSetSplit));

test("pkg-db-business ↛ @myofficehrm/db-catalog (schema-set split)", () =>
  expectViolation("packages/db/business/src/x.ts", POLICY.schemaSetSplit));

test("pkg-types ↛ @myofficehrm/contracts (D18 — wire helpers live in contracts)", () =>
  expectViolation(
    "packages/types/src/contracts-import.ts",
    POLICY.typesNoContracts,
  ));

test("pkg-types ↛ relative escape into packages/contracts (D18)", () =>
  expectViolation(
    "packages/types/src/contracts-escape.ts",
    // Cross-package relative escapes may report the target as a "local"
    // origin rather than its element type — pin the denied edge either way.
    new RegExp(
      `${POLICY.typesNoContracts.source}|no policy allowing dependencies from elements of type "pkg-types"`,
    ),
  ));

test("shared ↛ @myofficehrm/db-catalog (platform executor lives in catalog/ only)", () =>
  expectViolation("apps/api/src/shared/dbcat.ts", POLICY.sharedDbCatalog));

test("shared ↛ @myofficehrm/migration-spike (spike ban covers shared/)", () =>
  expectViolation("apps/api/src/shared/spike.ts", POLICY.spikes));

test("catalog ↛ @myofficehrm/orm-spike (spike ban covers catalog/)", () =>
  expectViolation("apps/api/src/catalog/spike.ts", POLICY.spikes));

test("pkg-db-catalog ↛ @myofficehrm/migration-spike (spike ban covers db-*)", () =>
  expectViolation("packages/db/catalog/src/spike.ts", POLICY.spikes));

// ── Symbol bans (P1-T2) — names denied through ALLOWED element edges ──
// These fixtures sit on matrix-legal paths (hrm→shared, catalog→shared,
// bff→shared, api→shared): if only no-restricted-imports fires, the
// symbol layer is doing the work the matrix structurally cannot.

test("hrm ↛ getRuntimePool via allowed shared/ edge (raw-pool seam)", () =>
  expectSymbolViolation("apps/api/src/hrm/raw-pool.ts", SYMBOL.seam));

test("hrm ↛ namespace import of the runtime-pool module (specifier ban)", () =>
  expectSymbolViolation("apps/api/src/hrm/pool-module.ts", SYMBOL.seam));

test("api root ↛ getRuntimePool (composition root is not a seam)", () =>
  expectSymbolViolation("apps/api/src/pool.ts", SYMBOL.seam));

test("payroll ↛ PLATFORM_EXECUTOR (symbol ban + matrix default-deny)", async () => {
  await expectSymbolViolation(
    "apps/api/src/payroll/platform-exec.ts",
    SYMBOL.platform,
  );
  await expectViolation(
    "apps/api/src/payroll/platform-exec.ts",
    noPolicy("payroll", "catalog"),
  );
});

test("bff ↛ TENANT_DIRECTORY via allowed shared/ edge (resolution internals)", () =>
  expectSymbolViolation(
    "apps/api/src/bff/tenant-directory.ts",
    SYMBOL.resolution,
  ));

test("platform ↛ TenantResolver via allowed shared/ edge (no re-resolution)", () =>
  expectSymbolViolation(
    "apps/api/src/platform/resolver.ts",
    SYMBOL.resolution,
  ));

test("catalog ↛ TENANT_EXECUTOR via allowed shared/ edge (never withTenant)", () =>
  expectSymbolViolation(
    "apps/api/src/catalog/with-tenant.ts",
    SYMBOL.catalogTenant,
  ));

test("hrm ↛ BusinessPoolRegistry via allowed shared/ edge (adr/0010 confinement)", () =>
  expectSymbolViolation(
    "apps/api/src/hrm/placement-internals.ts",
    SYMBOL.placement,
  ));

test("catalog ↛ TenantDbResolver via allowed shared/ edge (adr/0010 confinement)", () =>
  expectSymbolViolation(
    "apps/api/src/catalog/placement-internals.ts",
    SYMBOL.placement,
  ));

test("api root ↛ RoutingTenantExecutor (composition root is not the routing seam)", () =>
  expectSymbolViolation(
    "apps/api/src/placement-internals.ts",
    SYMBOL.placement,
  ));

test("shared outside db ↛ TenantPlacementError (internal sibling confinement)", () =>
  expectSymbolViolation(
    "apps/api/src/shared/placement-internals.ts",
    SYMBOL.placement,
  ));

test("shared ↛ re-export of PLATFORM_EXECUTOR (never re-exported clause)", async () => {
  await expectSymbolViolation(
    "apps/api/src/shared/platform-reexport.ts",
    SYMBOL.platform,
  );
  await expectViolation(
    "apps/api/src/shared/platform-reexport.ts",
    noPolicy("shared", "catalog"),
  );
});

test("pkg-theme ↛ getRuntimePool via relative escape (symbol ban + matrix)", async () => {
  await expectSymbolViolation("packages/theme/src/pool-import.ts", SYMBOL.seam);
  // Cross-package relative escapes report as "local" origin, not the
  // target element type — the default-deny still names the FROM element.
  await expectViolation(
    "packages/theme/src/pool-import.ts",
    /no policy allowing dependencies from elements of type "pkg-theme"/,
  );
});

// ── Controls — allowed edges must stay silent ─────────────────────────

test("shared → DB driver `pg` (executor construction exception)", () =>
  expectClean("apps/api/src/shared/x.ts"));

test("shared → @myofficehrm/db-business (withTenant() construction)", () =>
  expectClean("apps/api/src/shared/dbbiz.ts"));

test("app-web → @myofficehrm/ui (baseline external allow)", () =>
  expectClean("apps/web/src/allowed-ui.ts"));

test("pkg-db-business → DB driver `pg` (driver-layer owner)", () =>
  expectClean("packages/db/business/src/pool.ts"));

test("pkg-db-catalog → DB driver `pg` (driver-layer owner)", () =>
  expectClean("packages/db/catalog/src/pool.ts"));

test("same-bucket relative import (checkInternals skip)", () =>
  expectClean("apps/api/src/payroll/ok.ts"));

// ── Symbol-ban controls — the legitimate names must stay silent ───────

test("catalog → getRuntimePool (catalog IS a construction seam)", () =>
  expectClean("apps/api/src/catalog/platform-executor.ts"));

test("hrm → TENANT_EXECUTOR + TenantContext (the allowed contract)", () =>
  expectClean("apps/api/src/hrm/tenant-work.ts"));

test("api root → TenantResolutionMiddleware (consumer.apply seam)", () =>
  expectClean("apps/api/src/app.ts"));

test("shared/db tenant-executor composition may import the sibling placement internals", () =>
  expectClean("apps/api/src/shared/db/tenant-executor.ts"));
