import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { describe, expect, it } from "vitest";

import type { BusinessTx } from "./executor.js";
import * as schema from "./schema.js";
import {
  updateMenuDefinition,
  type MenuDefinitionRow,
} from "./studio-queries.js";

/**
 * `02` §10.1 precondition pattern — non-DB lane. A fake `pg` client
 * stands in for the driver: the assertions are the emitted SQL/params
 * (the WHERE carries `rowversion = expected` only when a precondition
 * is present) and the three settled outcomes. The atomicity + grant
 * shape against a real `app_runtime` connection is DB-gated coverage
 * that lands with the first menu-endpoint consumer.
 */

interface Call {
  text: string;
  values: unknown[];
}

const COLUMNS = Object.keys(
  getTableColumns(schema.menuDefinitions),
) as (keyof MenuDefinitionRow)[];

const NOW = new Date("2026-12-10T08:00:00.000Z");

const ROW: MenuDefinitionRow = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  id: "00000000-0000-4000-8000-0000000000aa",
  key: "main-navigation",
  name: "Main navigation",
  version: 1,
  status: "draft",
  isWorkspace: false,
  baseVersion: null,
  schemaVersion: 1,
  idempotencyKey: null,
  idempotencyFingerprint: null,
  publishedAt: null,
  publishedBy: null,
  rowversion: 5,
  createdAt: NOW,
  updatedAt: NOW,
  createdBy: null,
  updatedBy: null,
  deletedBy: null,
  deletedAt: null,
  purgedAt: null,
};

const ACTOR = "00000000-0000-4000-8000-0000000000bb";

/** A row as node-postgres returns it in `rowMode: "array"`. */
function wireRow(row: MenuDefinitionRow): unknown[] {
  return COLUMNS.map((column) => {
    const value = row[column];
    return value instanceof Date ? value.toISOString() : value;
  });
}

/** A drizzle handle over a scripted client — each query pops the next
 *  result set (`[]` = zero rows). */
function fakeTx(results: MenuDefinitionRow[][]): {
  tx: BusinessTx;
  calls: Call[];
} {
  const calls: Call[] = [];
  const client = {
    query: (config: { text: string }, values: unknown[] = []) => {
      calls.push({ text: config.text, values });
      const rows = (results.shift() ?? []).map(wireRow);
      return Promise.resolve({ rows, rowCount: rows.length, fields: [] });
    },
  };
  const db = drizzle({ client: client as never, schema });
  return { tx: db as unknown as BusinessTx, calls };
}

/** The WHERE clause only — between ` where ` and ` returning `/end. */
function whereOf(call: Call | undefined): string {
  const text = call?.text ?? "";
  const lower = text.toLowerCase();
  const start = lower.indexOf(" where ");
  const end = lower.indexOf(" returning ", start);
  return text.slice(start, end === -1 ? undefined : end);
}

/** The bound value of `"rowversion" = $n` in the WHERE, if present. */
function boundRowversion(call: Call | undefined): unknown {
  const match = /"rowversion" = \$(\d+)/.exec(whereOf(call));
  return match === null ? undefined : call?.values[Number(match[1]) - 1];
}

describe("updateMenuDefinition — §10.1 preconditioned form", () => {
  it("adds rowversion = expected to the WHERE and settles `updated`", async () => {
    const updated = { ...ROW, name: "Renamed", rowversion: 6 };
    const { tx, calls } = fakeTx([[updated]]);

    const result = await updateMenuDefinition(
      tx,
      ROW.id,
      { name: "Renamed" },
      { expectedRowversion: 5 },
    );

    expect(result).toEqual({ outcome: "updated", row: updated });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.text.toLowerCase()).toMatch(/^update /);
    expect(boundRowversion(calls[0])).toBe(5);
    // The bump stays in the SET regardless of the precondition.
    expect(calls[0]?.text).toContain(
      `"rowversion" = "business"."menu_definitions"."rowversion" + 1`,
    );
  });

  it("zero rows + the row still resolves → `conflict` carrying the current row", async () => {
    const current = { ...ROW, name: "Theirs", rowversion: 7 };
    const { tx, calls } = fakeTx([[], [current]]);

    const result = await updateMenuDefinition(
      tx,
      ROW.id,
      { name: "Mine" },
      { expectedRowversion: 5 },
    );

    expect(result).toEqual({ outcome: "conflict", current });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.text.toLowerCase()).toMatch(/^select /);
    expect(calls[1]?.values).toContain(ROW.id);
  });

  it("zero rows + the row is gone → `notFound`", async () => {
    const { tx } = fakeTx([[], []]);

    const result = await updateMenuDefinition(
      tx,
      ROW.id,
      { name: "Mine" },
      { expectedRowversion: 5 },
    );

    expect(result).toEqual({ outcome: "notFound" });
  });

  it("keeps the status guard alongside the rowversion predicate", async () => {
    const { tx, calls } = fakeTx([[ROW]]);

    await updateMenuDefinition(
      tx,
      ROW.id,
      { status: "published" },
      { expectedRowversion: 5, expectedStatus: "draft" },
    );

    expect(whereOf(calls[0])).toMatch(/"status" = \$\d+/);
    expect(calls[0]?.values).toContain("draft");
    expect(boundRowversion(calls[0])).toBe(5);
  });

  it("stamps updated_by in the SET beside the bump — the conflict modal's writer", async () => {
    const updated = { ...ROW, updatedBy: ACTOR, rowversion: 6 };
    const { tx, calls } = fakeTx([[updated]]);

    const result = await updateMenuDefinition(
      tx,
      ROW.id,
      { updatedBy: ACTOR },
      { expectedRowversion: 5 },
    );

    expect(result).toEqual({ outcome: "updated", row: updated });
    const text = calls[0]?.text ?? "";
    const set = text.slice(0, text.toLowerCase().indexOf(" where "));
    expect(set).toMatch(/"updated_by" = \$\d+/);
    expect(calls[0]?.values).toContain(ACTOR);
    expect(boundRowversion(calls[0])).toBe(5);
  });

  it("guard without expectedRowversion → no predicate, still a typed outcome", async () => {
    const { tx, calls } = fakeTx([[], [ROW]]);

    const result = await updateMenuDefinition(
      tx,
      ROW.id,
      { name: "Mine" },
      { expectedStatus: "published" },
    );

    expect(whereOf(calls[0])).not.toMatch(/"rowversion"/);
    expect(result).toEqual({ outcome: "conflict", current: ROW });
  });
});

describe("updateMenuDefinition — legacy form is unchanged", () => {
  it("returns the row with no rowversion predicate", async () => {
    const { tx, calls } = fakeTx([[ROW]]);

    const row = await updateMenuDefinition(tx, ROW.id, { name: "x" }, "draft");

    expect(row).toEqual(ROW);
    expect(whereOf(calls[0])).not.toMatch(/"rowversion"/);
  });

  it("zero rows stays `undefined` — no re-read", async () => {
    const { tx, calls } = fakeTx([[]]);

    const row = await updateMenuDefinition(tx, ROW.id, { name: "x" });

    expect(row).toBeUndefined();
    expect(calls).toHaveLength(1);
  });
});
