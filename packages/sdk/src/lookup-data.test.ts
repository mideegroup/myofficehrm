import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import type { LookupDataReader, LookupDataValueView } from "./lookup-data.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SOURCE = join(HERE, "lookup-data.ts");

function importsOf(file: string): string[] {
  return ts
    .preProcessFile(readFileSync(file, "utf8"), true, true)
    .importedFiles.map(({ fileName }) => fileName);
}

describe("LookupDataReader SDK contract", () => {
  it("imports only the published contracts package", () => {
    expect([...new Set(importsOf(SOURCE))]).toEqual(["@myofficehrm/contracts"]);
  });

  it("types retained inactive or archived value positions as nullable", () => {
    /* Compile-time wire proof: resolution reads historical rows too, so only
     * the active runtime option lane may treat a dense rank as non-null. */
    const retained: LookupDataValueView = {
      id: "22222222-2222-4222-8222-222222222222",
      listCode: "SYS_EMPLOYMENT_TYPE",
      label: "Archived label",
      position: null,
      listState: "active",
      valueState: "archived",
      selectable: false,
    };
    const active: LookupDataValueView = {
      ...retained,
      position: 1,
      valueState: "active",
      selectable: true,
    };
    expect(retained.position).toBeNull();
    expect(active.position).toBe(1);
  });

  it("exposes no tenant id, query builder, transaction, or executor", () => {
    // Type-level proof: a conforming implementation is assignable without
    // ever seeing host persistence or tenancy types.
    const reader: LookupDataReader = {
      getOptions: async (listCode) => {
        expect(typeof listCode).toBe("string");
        return { listCode, listState: "active", selectable: true, items: [] };
      },
      getChildOptions: async (parentListCode) => ({
        parentListCode,
        parentListState: "active",
        childListCode: null,
        childListState: null,
        selectable: false,
        items: [],
      }),
      validateSelectableValues: async () => ({ valid: true, failures: [] }),
      resolveValues: async (ids) => ids.map(() => null),
    };
    expect(Object.keys(reader).sort()).toEqual([
      "getChildOptions",
      "getOptions",
      "resolveValues",
      "validateSelectableValues",
    ]);
    const source = readFileSync(SOURCE, "utf8");
    for (const forbidden of [
      "tenantId",
      "BusinessTx",
      "TenantExecutor",
      "drizzle",
      "@nestjs",
      "db-business",
      "Repository",
    ]) {
      expect(source).not.toContain(forbidden);
    }
  });
});
