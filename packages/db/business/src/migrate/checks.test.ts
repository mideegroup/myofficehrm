import { describe, expect, it } from "vitest";

import { config } from "./config.js";
import { connect } from "./db.js";
import { coverage } from "./coverage.js";
import { isolation } from "./isolation.js";
import { compat } from "./compat.js";

/**
 * DB-gated integration checks — these run the productized assertions
 * against a real bootstrapped + migrated Postgres. They require:
 *   MIGRATION_DATABASE_URL  (app_migration — coverage, owner leg)
 *   BUSINESS_DATABASE_URL   (app_runtime — isolation + compat)
 *   MIGRATION_ADMIN_URL     (superuser — isolation admin leg, teardown)
 * …and the target DB already bootstrapped + applied
 * (`migrate bootstrap && migrate apply` — the CI integration job does
 * exactly that before running this suite).
 *
 * Without the env set every test skips: `pnpm test` stays green on a
 * machine with no Postgres, and setting the URLs opts the checks in.
 */
const DB =
  !!process.env.MIGRATION_DATABASE_URL &&
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.MIGRATION_ADMIN_URL;
const envIt = DB ? it : it.skip;

describe("schema-policy coverage (adr/0007 cond 4)", () => {
  envIt(
    "every business table carries RLS + FORCE + tenant policy; every catalog table is enumerated + RLS-free",
    async () => {
      const r = await coverage();
      expect(r.failures).toEqual([]);
      expect(r.ok).toBe(true);
    },
  );

  envIt(
    "a rogue business table without the posture FAILS the check",
    async () => {
      const client = await connect(config.migrationUrl);
      try {
        await client.query(
          `CREATE TABLE IF NOT EXISTS business.no_policy_demo (
           tenant_id uuid NOT NULL, id uuid NOT NULL,
           PRIMARY KEY (tenant_id, id)
         )`,
        );
        const r = await coverage();
        expect(r.ok).toBe(false);
        expect(r.failures.join("\n")).toMatch(/no_policy_demo/);
      } finally {
        await client
          .query("DROP TABLE IF EXISTS business.no_policy_demo")
          .catch(() => {});
        await client.end().catch(() => {});
      }
      const after = await coverage();
      expect(after.ok).toBe(true);
    },
  );
});

describe("RLS isolation (adr/0007 cond 1 + 9)", () => {
  envIt(
    "per-tenant visibility, fail-closed unset GUC, owner-under-FORCE zero, admin sees all",
    async () => {
      await expect(isolation()).resolves.toBeUndefined();
    },
  );
});

describe("N/N−1 compat replay (spec 08 §3)", () => {
  envIt("the vN−1 query surface replays on the current schema", async () => {
    await expect(compat()).resolves.toBeUndefined();
  });
});
