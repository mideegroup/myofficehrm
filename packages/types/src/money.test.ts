import { describe, expect, it } from "vitest";

import {
  add,
  compare,
  CurrencyMismatchError,
  equals,
  fromMajor,
  isZero,
  minorUnitsOf,
  money,
  negate,
  rescaleMinorUnits,
  sub,
  toCurrencyCode,
  toMajorString,
  zero,
} from "./money.js";

const USD = toCurrencyCode("USD");
const EUR = toCurrencyCode("EUR");
const JPY = toCurrencyCode("JPY");
const BHD = toCurrencyCode("BHD");
const CLF = toCurrencyCode("CLF");

describe("CurrencyCode", () => {
  it("accepts upper alpha-3 codes", () => {
    expect(toCurrencyCode("LKR")).toBe("LKR");
  });

  it("rejects malformed codes", () => {
    expect(() => toCurrencyCode("usd")).toThrow(RangeError);
    expect(() => toCurrencyCode("US")).toThrow(RangeError);
    expect(() => toCurrencyCode("USDD")).toThrow(RangeError);
    expect(() => toCurrencyCode("US1")).toThrow(RangeError);
  });
});

describe("minorUnitsOf", () => {
  it("covers the ISO-4217 exception exponents", () => {
    expect(minorUnitsOf(JPY)).toBe(0);
    expect(minorUnitsOf(toCurrencyCode("KRW"))).toBe(0);
    expect(minorUnitsOf(BHD)).toBe(3);
    expect(minorUnitsOf(toCurrencyCode("KWD"))).toBe(3);
    expect(minorUnitsOf(CLF)).toBe(4);
    expect(minorUnitsOf(toCurrencyCode("UYW"))).toBe(4);
  });

  it("models non-decimal specials as exponent 2 (documented deviation)", () => {
    expect(minorUnitsOf(toCurrencyCode("MRU"))).toBe(2);
    expect(minorUnitsOf(toCurrencyCode("MGA"))).toBe(2);
  });

  it("defaults unlisted codes to 2", () => {
    expect(minorUnitsOf(USD)).toBe(2);
    expect(minorUnitsOf(toCurrencyCode("ZZZ"))).toBe(2);
    expect(minorUnitsOf(toCurrencyCode("XAU"))).toBe(2);
  });
});

describe("fromMajor / toMajorString round-trips", () => {
  it.each([
    ["123", JPY, 123n, "123"],
    ["12.345", BHD, 12345n, "12.345"],
    ["12.3456", CLF, 123456n, "12.3456"],
    ["0.05", USD, 5n, "0.05"],
    ["-12.30", USD, -1230n, "-12.30"],
    ["999999999.99", USD, 99999999999n, "999999999.99"],
    ["12.3", USD, 1230n, "12.30"],
  ])("%s %s → %s minor → %s", (input, code, expectedMinor, expectedOut) => {
    const m = fromMajor(input, code);
    expect(m.amountMinor).toBe(expectedMinor);
    expect(toMajorString(m)).toBe(expectedOut);
  });

  it("pads and signs correctly at the edges", () => {
    expect(toMajorString(money(0n, USD))).toBe("0.00");
    expect(toMajorString(money(5n, USD))).toBe("0.05");
    expect(toMajorString(money(-5n, USD))).toBe("-0.05");
    expect(toMajorString(money(-1000n, JPY))).toBe("-1000");
    expect(toMajorString(money(1n, CLF))).toBe("0.0001");
    expect(toMajorString(money(100n, USD))).toBe("1.00");
  });

  it("rejects malformed input", () => {
    expect(() => fromMajor("abc", USD)).toThrow(RangeError);
    expect(() => fromMajor("1.2.3", USD)).toThrow(RangeError);
    expect(() => fromMajor("", USD)).toThrow(RangeError);
    expect(() => fromMajor("12,34", USD)).toThrow(RangeError);
  });
});

describe("arithmetic", () => {
  it("adds, subtracts, negates in the same currency", () => {
    const a = fromMajor("1.00", USD);
    const b = fromMajor("2.50", USD);
    expect(toMajorString(add(a, b))).toBe("3.50");
    expect(toMajorString(sub(a, b))).toBe("-1.50");
    expect(toMajorString(negate(b))).toBe("-2.50");
    expect(negate(negate(b)).amountMinor).toBe(250n);
  });

  it("compares and equates same-currency amounts", () => {
    const a = money(100n, USD);
    const b = money(250n, USD);
    expect(compare(a, b)).toBe(-1);
    expect(compare(b, a)).toBe(1);
    expect(compare(a, a)).toBe(0);
    expect(equals(a, money(100n, USD))).toBe(true);
    expect(equals(a, b)).toBe(false);
    expect(isZero(zero(USD))).toBe(true);
    expect(isZero(a)).toBe(false);
  });

  it("rejects cross-currency — a domain decision, not Money's (15 §1)", () => {
    const usd = money(100n, USD);
    const eur = money(100n, EUR);
    expect(() => add(usd, eur)).toThrow(CurrencyMismatchError);
    expect(() => sub(usd, eur)).toThrow(CurrencyMismatchError);
    expect(() => compare(usd, eur)).toThrow(CurrencyMismatchError);
    expect(() => equals(usd, eur)).toThrow(CurrencyMismatchError);
    expect(() => add(usd, eur)).toThrow(RangeError); // subclass
  });
});

describe("rescaleMinorUnits — rounding modes on x.5 boundaries", () => {
  // 125 milli-units → 2-exp is a tie at .5
  it.each([
    ["half-up", 13n],
    ["half-even", 12n],
    ["truncate", 12n],
  ] as const)("125 (exp 3→2) %s → %s", (mode, expected) => {
    expect(rescaleMinorUnits(125n, 3, 2, mode)).toBe(expected);
  });

  it.each([
    ["half-up", 14n],
    ["half-even", 14n], // 13 is odd → rounds to even 14
    ["truncate", 13n],
  ] as const)("135 (exp 3→2) %s → %s", (mode, expected) => {
    expect(rescaleMinorUnits(135n, 3, 2, mode)).toBe(expected);
  });

  it.each([
    ["half-up", -13n], // away from zero
    ["half-even", -12n], // 12 is even
    ["truncate", -12n], // toward zero
  ] as const)("-125 (exp 3→2) %s → %s", (mode, expected) => {
    expect(rescaleMinorUnits(-125n, 3, 2, mode)).toBe(expected);
  });

  it("upscales exactly and short-circuits same-exponent", () => {
    expect(rescaleMinorUnits(5n, 2, 4, "truncate")).toBe(500n);
    expect(rescaleMinorUnits(123n, 2, 2, "half-up")).toBe(123n);
    expect(rescaleMinorUnits(-7n, 0, 3, "truncate")).toBe(-7000n);
  });

  it("rejects non-integer/negative exponents", () => {
    expect(() => rescaleMinorUnits(1n, 2.5, 1, "half-up")).toThrow(RangeError);
    expect(() => rescaleMinorUnits(1n, 2, -1, "half-up")).toThrow(RangeError);
  });
});

describe("fromMajor rounding on excess precision", () => {
  it.each([
    ["half-up", 1001n, "10.01"],
    ["half-even", 1000n, "10.00"], // 1000 is even
    ["truncate", 1000n, "10.00"],
  ] as const)('"10.005" USD %s → %s minor', (mode, expectedMinor, str) => {
    const m = fromMajor("10.005", USD, mode);
    expect(m.amountMinor).toBe(expectedMinor);
    expect(toMajorString(m)).toBe(str);
  });

  it('rounds "10.015" half-even to the even cent', () => {
    expect(fromMajor("10.015", USD, "half-even").amountMinor).toBe(1002n);
    expect(fromMajor("10.015", USD, "half-up").amountMinor).toBe(1002n);
    expect(fromMajor("10.015", USD, "truncate").amountMinor).toBe(1001n);
  });
});
