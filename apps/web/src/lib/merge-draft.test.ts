import { describe, expect, it } from "vitest";

import { applyResolutions, mergeDraft, valuesEqual } from "./merge-draft";

/**
 * `02` §10.1 three-way merge truth table — baseline (loaded), draft
 * (user), fresh (the 409 `current`).
 */

interface Rec {
  rowversion: number;
  name: string;
  code: string;
  note: string | null;
  tags: string[];
  amount: { amountMinor: string; currencyCode: string };
}

const BASE: Rec = {
  rowversion: 3,
  name: "Main",
  code: "MAIN",
  note: null,
  tags: ["a"],
  amount: { amountMinor: "100", currencyCode: "LKR" },
};

describe("mergeDraft truth table", () => {
  it("dirty + server-clean → auto-applies the draft", () => {
    const draft = { ...BASE, name: "Mine" };
    const fresh = { ...BASE, rowversion: 4 };

    const result = mergeDraft(BASE, draft, fresh);

    expect(result.merged.name).toBe("Mine");
    expect(result.autoApplied).toEqual(["name"]);
    expect(result.conflicts).toEqual([]);
  });

  it("dirty + server-moved to a different value → conflict carrying all three", () => {
    const draft = { ...BASE, name: "Mine" };
    const fresh = { ...BASE, rowversion: 4, name: "Theirs" };

    const result = mergeDraft(BASE, draft, fresh);

    expect(result.conflicts).toEqual([
      { field: "name", baseline: "Main", server: "Theirs", draft: "Mine" },
    ]);
    expect(result.autoApplied).toEqual([]);
    // Provisionally mine — never dropped before the user decides.
    expect(result.merged.name).toBe("Mine");
  });

  it("untouched fields take fresh (including the new rowversion)", () => {
    const draft = { ...BASE, name: "Mine" };
    const fresh = { ...BASE, rowversion: 4, code: "NAV", note: "server" };

    const result = mergeDraft(BASE, draft, fresh);

    expect(result.merged).toEqual({
      ...fresh,
      name: "Mine",
    });
    expect(result.merged.rowversion).toBe(4);
  });

  it("both sides changed to the same value → no conflict, not auto-applied", () => {
    const draft = { ...BASE, name: "Same" };
    const fresh = { ...BASE, rowversion: 4, name: "Same" };

    const result = mergeDraft(BASE, draft, fresh);

    expect(result.merged.name).toBe("Same");
    expect(result.conflicts).toEqual([]);
    expect(result.autoApplied).toEqual([]);
  });

  it("compares nested values structurally as one field", () => {
    const draft = {
      ...BASE,
      tags: ["a", "b"],
      amount: { amountMinor: "100", currencyCode: "LKR" }, // equal, new identity
    };
    const fresh = {
      ...BASE,
      rowversion: 4,
      amount: { amountMinor: "250", currencyCode: "LKR" },
    };

    const result = mergeDraft(BASE, draft, fresh);

    expect(result.autoApplied).toEqual(["tags"]);
    expect(result.merged.tags).toEqual(["a", "b"]);
    expect(result.merged.amount).toEqual({
      amountMinor: "250",
      currencyCode: "LKR",
    });
    expect(result.conflicts).toEqual([]);
  });

  it("mixes outcomes across fields in one pass", () => {
    const draft = { ...BASE, name: "Mine", code: "MINE", note: "mine" };
    const fresh = { ...BASE, rowversion: 9, name: "Theirs", note: "mine" };

    const result = mergeDraft(BASE, draft, fresh);

    expect(result.autoApplied).toEqual(["code"]);
    expect(result.conflicts.map((c) => c.field)).toEqual(["name"]);
    expect(result.merged).toMatchObject({
      rowversion: 9,
      name: "Mine",
      code: "MINE",
      note: "mine",
    });
  });
});

describe("applyResolutions", () => {
  it("take-theirs swaps in the server value; unset keeps mine", () => {
    const draft = { ...BASE, name: "Mine", code: "MINE" };
    const fresh = { ...BASE, rowversion: 4, name: "Theirs", code: "THEIRS" };
    const { merged, conflicts } = mergeDraft(BASE, draft, fresh);

    const resolved = applyResolutions(merged, conflicts, { name: "theirs" });

    expect(resolved.name).toBe("Theirs");
    expect(resolved.code).toBe("MINE");
    expect(resolved.rowversion).toBe(4);
  });
});

describe("valuesEqual", () => {
  it("handles primitives, null vs undefined, arrays, objects, dates", () => {
    expect(valuesEqual(NaN, NaN)).toBe(true);
    expect(valuesEqual(null, undefined)).toBe(false);
    expect(valuesEqual([1, [2]], [1, [2]])).toBe(true);
    expect(valuesEqual({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(valuesEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(
      valuesEqual(new Date("2026-01-01"), new Date("2026-01-01T00:00:00Z")),
    ).toBe(true);
  });
});

describe("mergeDraft — linked fields", () => {
  interface Pay {
    amount: number;
    currency: string;
    frequency: string;
    name: string;
  }
  const PAY: Pay = {
    amount: 100,
    currency: "LKR",
    frequency: "monthly",
    name: "Base",
  };
  const linked = [["amount", "currency", "frequency"]] as const;

  it("both sides changed different fields of the group → the whole group conflicts", () => {
    const draft = { ...PAY, amount: 200 };
    const fresh = { ...PAY, currency: "USD" };

    const result = mergeDraft(PAY, draft, fresh, linked);

    expect(result.conflicts.map((conflict) => conflict.field)).toEqual([
      "amount",
      "currency",
      "frequency",
    ]);
    /* Provisionally one whole side — never a mix of the two. */
    expect(result.merged).toEqual(draft);
  });

  it("only one side changed the group → that side's whole group lands", () => {
    const mine = { ...PAY, amount: 200, frequency: "weekly" };
    const theirs = { ...PAY, currency: "USD" };

    expect(
      mergeDraft(PAY, mine, { ...PAY, name: "Theirs" }, linked),
    ).toMatchObject({
      merged: { ...mine, name: "Theirs" },
      autoApplied: ["amount", "frequency"],
      conflicts: [],
    });
    expect(
      mergeDraft(PAY, { ...PAY, name: "Mine" }, theirs, linked),
    ).toMatchObject({
      merged: { ...theirs, name: "Mine" },
      autoApplied: ["name"],
      conflicts: [],
    });
  });

  it("both sides made the same change → no conflict", () => {
    const same = { ...PAY, amount: 200, currency: "USD" };
    expect(mergeDraft(PAY, same, { ...same }, linked).conflicts).toEqual([]);
  });

  it("refuses a field declared in two groups", () => {
    expect(() =>
      mergeDraft(PAY, PAY, PAY, [
        ["amount", "currency"],
        ["currency", "frequency"],
      ]),
    ).toThrow(/more than one linked group/);
  });
});
