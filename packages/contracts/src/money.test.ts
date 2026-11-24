import { describe, expect, it } from "vitest";

import { money, toCurrencyCode, type CurrencyCode } from "@myofficehrm/types";

import {
  isMoneyDto,
  MoneyParseError,
  parseMoney,
  serializeMoney,
  type MoneyDto,
} from "./money.js";

const USD = toCurrencyCode("USD");
const JPY = toCurrencyCode("JPY");
const BHD = toCurrencyCode("BHD");
const CLF = toCurrencyCode("CLF");
const MGA = toCurrencyCode("MGA");
const MRU = toCurrencyCode("MRU");

/** The real wire path: serialize → JSON.stringify → JSON.parse → parse. */
const wireRoundTrip = (amountMinor: bigint, currencyCode: CurrencyCode) => {
  const dto = serializeMoney(money(amountMinor, currencyCode));
  return parseMoney(JSON.parse(JSON.stringify(dto)));
};

describe("serializeMoney → JSON → parseMoney round-trips exactly", () => {
  it.each([
    // every minor-unit class: JPY=0, USD=2, BHD=3, CLF=4, MGA/MRU=5-subunit
    [12345n, USD],
    [123n, JPY],
    [-1000n, JPY],
    [12345n, BHD],
    [123456n, CLF],
    [100n, MGA],
    [20n, MRU],
    [0n, USD],
    [-5n, USD],
    // 2^53 + 1 — the first integer `Number()` cannot represent
    [9007199254740993n, USD],
    [-9007199254740993n, USD],
    // far past the 64-bit boundary
    [123456789012345678901234567890n, USD],
    [-99999999999999999999n, BHD],
  ])("%s minor units %s survives the wire", (amountMinor, currencyCode) => {
    const back = wireRoundTrip(amountMinor, currencyCode);
    expect(back.amountMinor).toBe(amountMinor);
    expect(back.currencyCode).toBe(currencyCode);
  });

  it("serializes canonically — integer string, no -0, no leading zeros", () => {
    expect(serializeMoney(money(0n, USD))).toEqual<MoneyDto>({
      amountMinor: "0",
      currencyCode: "USD",
    });
    expect(serializeMoney(money(-50n, USD)).amountMinor).toBe("-50");
    // non-canonical wire input normalizes on parse, re-serializes clean
    expect(
      serializeMoney(parseMoney({ amountMinor: "007", currencyCode: "USD" }))
        .amountMinor,
    ).toBe("7");
    expect(
      parseMoney({ amountMinor: "-0", currencyCode: "USD" }).amountMinor,
    ).toBe(0n);
  });

  it("JSON.stringify on the DTO is stable and lossless", () => {
    const dto = serializeMoney(money(9007199254740993n, USD));
    expect(JSON.stringify(dto)).toBe(
      '{"amountMinor":"9007199254740993","currencyCode":"USD"}',
    );
  });
});

describe("parseMoney rejects anything that would silently lose precision", () => {
  it.each<[string, unknown]>([
    // non-object shapes
    ["null", null],
    ["undefined", undefined],
    ["bare string", "12345"],
    ["bare number", 123],
    ["empty array", []],
    ["tuple", ["12345", "USD"]],
    // missing half of the pair — spec 03 §10's invariant
    ["empty object", {}],
    ["amountMinor only", { amountMinor: "5" }],
    ["currencyCode only", { currencyCode: "USD" }],
    // amountMinor as a JSON number — floats lose fraction, >2^53 is
    // already rounded by JSON.parse before we ever see it
    ["number 5", { amountMinor: 5, currencyCode: "USD" }],
    ["float 5.5", { amountMinor: 5.5, currencyCode: "USD" }],
    ["number >2^53", { amountMinor: 9007199254740993, currencyCode: "USD" }],
    ["NaN", { amountMinor: NaN, currencyCode: "USD" }],
    // wire is a string, not bigint
    ["bigint 5n", { amountMinor: 5n, currencyCode: "USD" }],
    // amountMinor strings that are not plain integers
    ["empty string", { amountMinor: "", currencyCode: "USD" }],
    ["whitespace", { amountMinor: " ", currencyCode: "USD" }],
    ["leading space", { amountMinor: " 12", currencyCode: "USD" }],
    ["trailing space", { amountMinor: "12 ", currencyCode: "USD" }],
    ["decimal point", { amountMinor: "1.5", currencyCode: "USD" }],
    ["negative fraction", { amountMinor: "-1.5", currencyCode: "USD" }],
    ["scientific", { amountMinor: "1e3", currencyCode: "USD" }],
    ["scientific upper", { amountMinor: "1E3", currencyCode: "USD" }],
    ["hex", { amountMinor: "0x10", currencyCode: "USD" }],
    ["plus sign", { amountMinor: "+5", currencyCode: "USD" }],
    ["alpha", { amountMinor: "abc", currencyCode: "USD" }],
    ["comma decimal", { amountMinor: "12,34", currencyCode: "USD" }],
    ["underscore", { amountMinor: "1_000", currencyCode: "USD" }],
    ["sign only", { amountMinor: "-", currencyCode: "USD" }],
    ["NaN string", { amountMinor: "NaN", currencyCode: "USD" }],
    ["Infinity", { amountMinor: "Infinity", currencyCode: "USD" }],
    // currencyCode must be ISO-4217 alpha-3
    ["lowercase code", { amountMinor: "5", currencyCode: "usd" }],
    ["short code", { amountMinor: "5", currencyCode: "US" }],
    ["long code", { amountMinor: "5", currencyCode: "USDD" }],
    ["digit code", { amountMinor: "5", currencyCode: "US1" }],
    ["empty code", { amountMinor: "5", currencyCode: "" }],
    ["numeric code", { amountMinor: "5", currencyCode: 123 }],
    ["null code", { amountMinor: "5", currencyCode: null }],
  ])("rejects %s", (_label, bad) => {
    expect(() => parseMoney(bad)).toThrow(MoneyParseError);
    expect(() => parseMoney(bad)).toThrow(RangeError); // subclass
    expect(isMoneyDto(bad)).toBe(false);
  });

  it("accepts extra fields — additive-within-version (13 §2)", () => {
    const parsed = parseMoney({
      amountMinor: "250",
      currencyCode: "USD",
      futureField: { nested: true },
    });
    expect(parsed.amountMinor).toBe(250n);
  });
});

describe("isMoneyDto", () => {
  it("accepts the canonical shape", () => {
    expect(isMoneyDto({ amountMinor: "12345", currencyCode: "USD" })).toBe(
      true,
    );
    expect(isMoneyDto({ amountMinor: "-1", currencyCode: "JPY" })).toBe(true);
  });

  it("agrees with parseMoney on unlisted-but-well-formed codes", () => {
    // toCurrencyCode validates the ^[A-Z]{3}$ SHAPE only — issued/active
    // membership is a schema-layer concern (ZZZ is even a real ISO-4217
    // test code). Guard and parser must never disagree.
    const dto = { amountMinor: "500", currencyCode: "ZZZ" };
    expect(isMoneyDto(dto)).toBe(true);
    expect(parseMoney(dto).currencyCode).toBe("ZZZ");
  });
});
