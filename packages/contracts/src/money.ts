/**
 * `Money` wire shape — spec `13` §5 canon, decided once (`00` §6 D18).
 *
 * Domain `Money` (`@myofficehrm/types`) is `amountMinor: bigint` and
 * `bigint` does not `JSON.stringify`, so the wire form carries the minor
 * units as a decimal integer STRING:
 * `{ "amountMinor": "-12345", "currencyCode": "BHD" }`. Integer minor
 * units keep the shape scale-blind — JPY=0, BHD=3, CLF=4, and the
 * MGA/MRU 1/5-subunit specials all serialize without the consumer
 * knowing the ISO-4217 exponent table — and the string stays lossless
 * past 2^53. No `Number()` conversion exists anywhere in the wire path;
 * a major-decimal string was rejected because it smuggles scale back
 * into the shape and reintroduces decimal-point/exponent ambiguity.
 *
 * Helper home (D18): `contracts` imports the domain `Money` from
 * `@myofficehrm/types` and converts to/from the wire shape; `types`
 * never imports `contracts` — domain primitives do not know the wire
 * (lint-enforced: `pkg-types` ↛ `@myofficehrm/contracts` +
 * `pkg-contracts` element escapes).
 *
 * `parseMoney` is STRICT: a malformed money field is a 422-class input
 * error, never a truncated amount. Anything that would silently lose
 * precision is rejected — JSON numbers (floats, or integers already
 * rounded by `JSON.parse` past 2^53), fractional/exponential string
 * forms, non-integer minor units, empty/whitespace strings, and
 * `currencyCode` values outside the ISO alpha-3 shape. Serialization is
 * canonical (minimal digits, no `+`, `-` only on real negatives);
 * parsing accepts any decimal integer literal and normalizes
 * (`"007"`/`"-0"` → `7n`/`0n`) — normalization never loses precision.
 * Unknown fields are tolerated: additive-within-version is the
 * contract's evolution rule (`13` §2).
 */

import {
  toCurrencyCode,
  type CurrencyCode,
  type Money,
} from "@myofficehrm/types";

/** Canonical `Money` wire shape (spec `13` §5, `00` §6 D18). */
export interface MoneyDto {
  /** Minor-unit count as a decimal integer string (`"12345"`, `"-50"`). */
  amountMinor: string;
  /** ISO-4217 alpha-3 currency code (`"USD"`, `"LKR"`, `"JPY"`). */
  currencyCode: string;
}

/**
 * Malformed wire money — thrown by {@link parseMoney}. A `RangeError`
 * like the domain parsers (`toCurrencyCode`, `fromMajor`); the api layer
 * maps it to the canon 422 validation envelope (`13` §5).
 */
export class MoneyParseError extends RangeError {
  constructor(message: string) {
    super(message);
    this.name = "MoneyParseError";
  }
}

/** `-?` + digits — the only lossless `amountMinor` wire form. */
const AMOUNT_MINOR_PATTERN = /^-?\d+$/;

/**
 * `Money` → `MoneyDto`. `bigint` → decimal string is exact for every
 * magnitude; the branded `CurrencyCode` widens to `string` on the wire.
 */
export function serializeMoney({ amountMinor, currencyCode }: Money): MoneyDto {
  return { amountMinor: amountMinor.toString(), currencyCode };
}

/**
 * `MoneyDto`/unknown → `Money`. Accepts `unknown` because the boundary
 * it guards is where wire data enters — the whole point is checking
 * shape before trust. Throws {@link MoneyParseError} on anything that
 * is not the canonical pair.
 */
export function parseMoney(value: unknown): Money {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new MoneyParseError(
      "money must be an object { amountMinor, currencyCode }",
    );
  }
  const { amountMinor, currencyCode } = value as {
    amountMinor?: unknown;
    currencyCode?: unknown;
  };
  if (
    typeof amountMinor !== "string" ||
    !AMOUNT_MINOR_PATTERN.test(amountMinor)
  ) {
    throw new MoneyParseError(
      'money.amountMinor must be a decimal integer string of minor units (e.g. "12345")',
    );
  }
  if (typeof currencyCode !== "string") {
    throw new MoneyParseError(
      'money.currencyCode must be an ISO-4217 alpha-3 string (e.g. "USD")',
    );
  }
  // `BigInt` stays outside the try — `^-?\d+$` guarantees digits, so it
  // cannot throw; only the currency constructor can, which keeps the
  // catch's currencyCode attribution honest.
  const minor = BigInt(amountMinor);
  let code: CurrencyCode;
  try {
    code = toCurrencyCode(currencyCode);
  } catch {
    throw new MoneyParseError(
      `money.currencyCode is not ISO-4217 alpha-3: ${currencyCode}`,
    );
  }
  return { amountMinor: minor, currencyCode: code };
}

/**
 * Shape check without the throw — the same acceptance set as
 * {@link parseMoney} BY CONSTRUCTION: `amountMinor` must match the
 * integer pattern and `currencyCode` must pass the domain
 * `toCurrencyCode` constructor (it validates the `^[A-Z]{3}$` shape
 * only — whether a code is an issued/active ISO-4217 currency is a
 * schema-layer concern, so `ZZZ`-shaped codes pass both paths).
 */
export function isMoneyDto(value: unknown): value is MoneyDto {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const { amountMinor, currencyCode } = value as {
    amountMinor?: unknown;
    currencyCode?: unknown;
  };
  if (
    typeof amountMinor !== "string" ||
    !AMOUNT_MINOR_PATTERN.test(amountMinor) ||
    typeof currencyCode !== "string"
  ) {
    return false;
  }
  try {
    toCurrencyCode(currencyCode);
    return true;
  } catch {
    return false;
  }
}
