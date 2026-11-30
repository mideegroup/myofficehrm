import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const sourceFiles = readdirSync(new URL(".", import.meta.url))
  .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts"))
  .map((file) => join(file));

describe("closed-schema boundary", () => {
  it("uses no passthrough or catch-all object construction", () => {
    for (const file of sourceFiles) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).not.toContain(".passthrough(");
      expect(source).not.toContain(".catchall(");
    }
  });

  it("has no DB, React, or ambient-clock dependency in production sources", () => {
    for (const file of sourceFiles) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(source).not.toMatch(/from ["']drizzle|from ["']pg|from ["']react/);
      expect(source).not.toContain("Date.now(");
      expect(source).not.toContain("new Date(");
    }
  });
});
