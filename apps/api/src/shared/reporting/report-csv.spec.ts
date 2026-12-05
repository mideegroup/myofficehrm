import { describe, expect, it } from "vitest";

import { csvCellText } from "./report.service.js";

/** §15.3 — the CSV contract's serialization rules, unit-proven: canonical
 *  typed text, JSON for objects (money included), RFC-4180 quoting, and
 *  the type-aware formula-injection defense. */
describe("csvCellText — §15.3 canonical serialization", () => {
  it("null/undefined render empty", () => {
    expect(csvCellText(null, "string")).toBe("");
    expect(csvCellText(undefined, "string")).toBe("");
  });
  it("booleans serialize true/false", () => {
    expect(csvCellText(true, "boolean")).toBe("true");
    expect(csvCellText(false, "boolean")).toBe("false");
  });
  it("numbers stay canonical decimal text — never float-mangled", () => {
    expect(csvCellText("1000.50", "number")).toBe("1000.50");
    expect(csvCellText(42, "number")).toBe("42");
  });
  it("money objects serialize as JSON text (D18 lossless)", () => {
    // JSON text contains commas → RFC-4180 quoting wraps it.
    expect(
      csvCellText({ amountMinor: "1000", currencyCode: "LKR" }, "money"),
    ).toBe('"{""amountMinor"":""1000"",""currencyCode"":""LKR""}"');
  });
  it("formula-leading text is '-prefixed after whitespace trimming", () => {
    expect(csvCellText("=1+1", "string")).toBe("'=1+1");
    expect(csvCellText("  +cmd", "string")).toBe("'  +cmd");
    expect(csvCellText("@x", "string")).toBe("'@x");
    expect(csvCellText("-5", "string")).toBe("'-5");
    expect(csvCellText("\tx", "string")).toBe("'\tx");
  });
  it("typed numerics are exempt — negative numbers remain numbers", () => {
    expect(csvCellText("-5", "number")).toBe("-5");
    expect(csvCellText("-5.25", "number")).toBe("-5.25");
  });
  it("ordinary text passes unmodified", () => {
    expect(csvCellText("hello", "string")).toBe("hello");
  });
  it("RFC-4180 quoting — commas, quotes, CR/LF wrap and double", () => {
    expect(csvCellText("a,b", "string")).toBe('"a,b"');
    expect(csvCellText('she said "hi"', "string")).toBe('"she said ""hi"""');
    expect(csvCellText("line1\nline2", "string")).toBe('"line1\nline2"');
  });
  it("JSON text for objects/arrays is quoted when it contains commas", () => {
    expect(csvCellText({ id: "1", displayName: "x" }, "string")).toBe(
      '"{""id"":""1"",""displayName"":""x""}"',
    );
  });
  it("dates serialize ISO", () => {
    const d = new Date("2024-03-15T10:30:00.000Z");
    expect(csvCellText(d, "date")).toBe("2024-03-15");
    expect(csvCellText(d, "date-time")).toBe("2024-03-15T10:30:00.000Z");
  });
});
