import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { scanMigrations } from "./migrations.js";

let dirs: string[] = [];
function makeDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "migrations-test-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content);
  }
  return dir;
}

afterEach(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  dirs = [];
});

describe("scanMigrations", () => {
  it("orders a contiguous sequence across both schema sets", () => {
    const dir = makeDir({
      "0002_business_users.sql": "SELECT 2;",
      "0001_catalog_tenants.sql": "SELECT 1;",
      "README.md": "ignored — only NNNN_<target>_<name>.sql files scan",
      "policy-coverage.json": "{}",
    });
    const files = scanMigrations(dir);
    expect(files.map((f) => f.version)).toEqual([1, 2]);
    expect(files.map((f) => f.target)).toEqual(["catalog", "business"]);
    expect(files[0]?.checksum).toMatch(/^[0-9a-f]{64}$/);
    expect(files[0]?.transactional).toBe(true);
  });

  it("rejects a non-contiguous sequence (spec 14 §3 — no skipping)", () => {
    const dir = makeDir({
      "0001_catalog_tenants.sql": "SELECT 1;",
      "0003_business_users.sql": "SELECT 3;",
    });
    expect(() => scanMigrations(dir)).toThrow(/contiguous from 0001/);
  });

  it("rejects a sequence not starting at 0001", () => {
    const dir = makeDir({ "0002_business_users.sql": "SELECT 2;" });
    expect(() => scanMigrations(dir)).toThrow(/contiguous from 0001/);
  });

  it("parses the non-transactional header directive", () => {
    const dir = makeDir({
      "0001_business_users_idx.sql":
        "-- migrate: non-transactional\n" +
        "CREATE INDEX CONCURRENTLY users_email_idx ON business.users (email);\n",
      "0002_business_users.sql": "SELECT 1;",
    });
    const files = scanMigrations(dir);
    expect(files[0]?.transactional).toBe(false);
    expect(files[1]?.transactional).toBe(true);
  });
});
