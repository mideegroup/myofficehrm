/**
 * Lint self-test (P0-T11) — proves api-boundaries.mjs actually fires.
 *
 * Runs the production config against `fixtures/`, a miniature tree with
 * deliberate violators + clean controls. Built-in `node --test` + the
 * eslint Node API — zero new dependencies. `boundaries/root-path` is a
 * runtime-overridable settings key, so no production-code refactor is
 * needed: overrideConfig repoints it (and the TS resolver) at fixtures/.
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

/** Lint one fixture file (cwd-relative) → boundaries messages only. */
const lintFile = async (file) => {
  const [result] = await eslint.lintFiles([file]);
  const fatal = result.messages.find((m) => m.fatal);
  assert.equal(fatal, undefined, `parse error in ${file}: ${fatal?.message}`);
  return result.messages.filter((m) => m.ruleId === "boundaries/dependencies");
};

const expectViolation = async (file) => {
  const errors = await lintFile(file);
  assert.ok(
    errors.length > 0,
    `expected boundaries/dependencies error in ${file}, got none`,
  );
};

const expectClean = async (file) => {
  const errors = await lintFile(file);
  assert.deepEqual(
    errors,
    [],
    `expected no boundaries/dependencies errors in ${file}`,
  );
};

// ── Violators — every denied edge must light up ──────────────────────

test("payroll ↛ hrm internals (element matrix)", () =>
  expectViolation("apps/api/src/payroll/x.ts"));

test("domain bucket ↛ DB driver `pg` (driver denylist)", () =>
  expectViolation("apps/api/src/platform/x.ts"));

// Subpath specifiers cannot evade the bans: module.source is the BASE
// package name — `drizzle-orm/pg-core` → `drizzle-orm`, `pg/lib/utils`
// → `pg`, `@myofficehrm/db-business/x` → `@myofficehrm/db-business`
// (the plugin splits the remainder into `internalPath`). These pin the
// normalization so a plugin change can't silently reopen them.
test("domain bucket ↛ `drizzle-orm/pg-core` (subpath → base source)", () =>
  expectViolation("apps/api/src/platform/subpath.ts"));

test("domain bucket ↛ `pg/lib/utils` (subpath → base source)", () =>
  expectViolation("apps/api/src/hrm/pg-subpath.ts"));

test("app-web ↛ `@myofficehrm/db-business/<sub>` (subpath → base)", () =>
  expectViolation("apps/web/src/db-subpath.ts"));

test("domain bucket ↛ `myofficehrm-premium-foo/sub` (subpath → base)", () =>
  expectViolation("apps/api/src/hrm/premium.ts"));

test("catalog ↛ @myofficehrm/db-business (catalog/business split)", () =>
  expectViolation("apps/api/src/catalog/x.ts"));

test("hrm ↛ relative escape into apps/web (default-deny)", () =>
  expectViolation("apps/api/src/hrm/escape.ts"));

test("app-web ↛ relative escape into packages (default-deny)", () =>
  expectViolation("apps/web/src/pkg-escape.ts"));

test("app-web ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("apps/web/src/web.ts"));

test("app-storybook ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("apps/storybook/src/preview.ts"));

test("pkg-types ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("packages/types/src/x.ts"));

test("pkg-theme ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("packages/theme/src/x.ts"));

test("pkg-packs ↛ DB driver `pg` (extended coverage)", () =>
  expectViolation("packages/packs/lk/src/x.ts"));

test("pkg-db-catalog ↛ @myofficehrm/db-business (schema-set split)", () =>
  expectViolation("packages/db/catalog/src/x.ts"));

test("pkg-db-business ↛ @myofficehrm/db-catalog (schema-set split)", () =>
  expectViolation("packages/db/business/src/x.ts"));

// ── Controls — allowed edges must stay silent ─────────────────────────

test("shared → DB driver `pg` (executor construction exception)", () =>
  expectClean("apps/api/src/shared/x.ts"));

test("app-web → @myofficehrm/ui (baseline external allow)", () =>
  expectClean("apps/web/src/allowed-ui.ts"));

test("pkg-db-business → DB driver `pg` (driver-layer owner)", () =>
  expectClean("packages/db/business/src/pool.ts"));

test("pkg-db-catalog → DB driver `pg` (driver-layer owner)", () =>
  expectClean("packages/db/catalog/src/pool.ts"));

test("same-bucket relative import (checkInternals skip)", () =>
  expectClean("apps/api/src/payroll/ok.ts"));
