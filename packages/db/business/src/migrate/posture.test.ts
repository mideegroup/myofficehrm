import { describe, expect, it } from "vitest";

import {
  CANONICAL_TENANT_PREDICATE,
  matchesTenantPredicate,
} from "./posture.js";

/**
 * The canonical tenant-predicate gate (adr/0007 cond 1 — the predicate
 * is an EQUALITY, not an identifier list). Unit-level: the deparsed
 * `pg_get_expr` form the shipped migrations produce on PostgreSQL 18
 * must match; every identifier-complete-but-wrong predicate must fail.
 * The live-DB assertions for the same gate live in `checks.test.ts`
 * (DB-gated).
 */
describe("matchesTenantPredicate", () => {
  it("matches the deparsed form the migrations emit (pg_get_expr, PG18)", () => {
    expect(matchesTenantPredicate(CANONICAL_TENANT_PREDICATE)).toBe(true);
    expect(
      matchesTenantPredicate(
        "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)",
      ),
    ).toBe(true);
  });

  it("is whitespace-insensitive across the deparsed spelling", () => {
    expect(
      matchesTenantPredicate(
        "( tenant_id  =  ( NULLIF( current_setting( 'app.current_tenant_id'::text, true ), ''::text ) )::uuid )",
      ),
    ).toBe(true);
    expect(
      matchesTenantPredicate(
        "(tenant_id\n=\t(NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)",
      ),
    ).toBe(true);
  });

  it.each([
    // Identifier-complete but wrong — the failure class the
    // identifier-grep could not see (P1-T14 / review S2).
    "tenant_id = '00000000-0000-0000-0000-000000000000'::uuid AND current_setting('app.current_tenant_id', true) IS NOT NULL",
    "(tenant_id = '00000000-0000-0000-0000-000000000000'::uuid) OR (current_setting('app.current_tenant_id'::text, true) IS NOT NULL)",
    // Right column + GUC, wrong equality semantics.
    "(tenant_id <> (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)",
    "(current_setting('app.current_tenant_id'::text, true) IS NOT NULL) AND (tenant_id IS NOT NULL)",
    // Missing the fail-closed `nullif(…, '')` guard.
    "(tenant_id = (current_setting('app.current_tenant_id'::text, true))::uuid)",
    // Wrong GUC name.
    "(tenant_id = (NULLIF(current_setting('app.tenant_id'::text, true), ''::text))::uuid)",
    // Bare true / unrelated predicate.
    "true",
  ])("rejects a non-canonical predicate: %s", (expr) => {
    expect(matchesTenantPredicate(expr)).toBe(false);
  });
});
