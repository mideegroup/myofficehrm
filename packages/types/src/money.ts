/**
 * Money — integer minor units + ISO-4217 currency code.
 *
 * Spec `03` §10: `amount` + `currencyCode` always together — the `Money`
 * type makes the pair inseparable by construction. `amountMinor` is a
 * `bigint` count of minor units — never a float, never a `number`:
 * spec `15` §1 names rounding the classic silent-money-leak bug and
 * binary floating point is exactly that. Display/format goes through
 * {@link toMajorString} or `formatCurrency` (i18n.ts); no `toNumber` is
 * offered on purpose.
 *
 * Spec `15` §1: rounding mode + per-component precision are engine inputs,
 * not hardcoded — {@link rescaleMinorUnits} exposes all three modes now so
 * the payroll engine's per-component rounding strategy has its primitive.
 * Cross-currency arithmetic throws: conversion (rates source, input-vs-
 * reporting application point) is a payroll-domain decision, not a `Money`
 * concern.
 */

import type { Brand } from "./ids.js";

/** ISO-4217 alpha-3 currency code (e.g. `"USD"`, `"LKR"`, `"JPY"`). */
export type CurrencyCode = string & Brand<"CurrencyCode">;

/**
 * ISO-4217 minor-unit exponents — exceptions to the default of 2.
 *
 * - 0-exp: BIF CLP DJF GNF ISK JPY KMF KRW PYG RWF UGX UYI VND VUV
 *   XAF XOF XPF
 * - 3-exp: BHD IQD JOD KWD LYD OMR TND
 * - 4-exp: CLF UYW
 * - Non-decimal specials MGA + MRU: the real subunit is 1/5 of a major
 *   unit (iraimbilanja / khoums), not 1/100. They are modelled with
 *   exponent 2 — matching ISO-4217's published minor-unit digit count —
 *   so `amountMinor` is a count of centi-units and khoums-denominated
 *   amounts land on multiples of 20. An honest 1/5 model is rejected:
 *   it would break the uniform base-10 scaling every other helper relies
 *   on. The deviation is confined to this note.
 * - ISK at 0 is correct per ISO 4217 Amendment 137 (2007): aurar ceased
 *   legal tender in 2003 and SIX List One was amended 2 → 0 (pre-2007
 *   editions and stale tables still show 2 — CLDR agrees with 0).
 * - Metal codes (XAU/XAG/XPT/XPD) have no ISO minor unit; like any
 *   unlisted/future code they fall to the default 2.
 */
const MINOR_UNITS: Readonly<Record<string, number>> = {
  // 0 exponent
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  UYI: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  // 3 exponent
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
  // 4 exponent
  CLF: 4,
  UYW: 4,
  // Non-decimal specials — exponent modelled as 2 (see header note).
  MGA: 2,
  MRU: 2,
};

/** Default ISO-4217 exponent for codes absent from {@link MINOR_UNITS}. */
const DEFAULT_MINOR_UNITS = 2;

/**
 * Smart constructor — validates `^[A-Z]{3}` shape only. Whether the code
 * is an issued/active currency is a schema-layer concern (contracts/api).
 */
export function toCurrencyCode(code: string): CurrencyCode {
  if (!/^[A-Z]{3}$/.test(code)) {
    throw new RangeError(`Invalid ISO-4217 currency code: ${code}`);
  }
  return code as CurrencyCode;
}

/** Minor units per major unit for `code` (10^exponent divisor exponent). */
export function minorUnitsOf(code: CurrencyCode): number {
  return MINOR_UNITS[code] ?? DEFAULT_MINOR_UNITS;
}

/** `amount` + `currencyCode` — inseparable by construction (`03` §10). */
export interface Money {
  readonly amountMinor: bigint;
  readonly currencyCode: CurrencyCode;
}

/** Cross-currency arithmetic is a payroll-domain decision (`15` §1). */
export class CurrencyMismatchError extends RangeError {
  constructor(left: CurrencyCode, right: CurrencyCode) {
    super(
      `Currency mismatch: ${left} vs ${right} — convert explicitly in the domain layer`,
    );
    this.name = "CurrencyMismatchError";
  }
}

/** Rounding modes for the per-component strategy `15` §1 requires. */
export type RoundingMode = "half-up" | "half-even" | "truncate";

export function money(amountMinor: bigint, currencyCode: CurrencyCode): Money {
  return { amountMinor, currencyCode };
}

export function zero(currencyCode: CurrencyCode): Money {
  return { amountMinor: 0n, currencyCode };
}

export function isZero({ amountMinor }: Money): boolean {
  return amountMinor === 0n;
}

function assertSameCurrency(a: Money, b: Money): void {
  if (a.currencyCode !== b.currencyCode) {
    throw new CurrencyMismatchError(a.currencyCode, b.currencyCode);
  }
}

export function add(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return {
    amountMinor: a.amountMinor + b.amountMinor,
    currencyCode: a.currencyCode,
  };
}

export function sub(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return {
    amountMinor: a.amountMinor - b.amountMinor,
    currencyCode: a.currencyCode,
  };
}

export function negate(m: Money): Money {
  return { amountMinor: -m.amountMinor, currencyCode: m.currencyCode };
}

/** -1 / 0 / 1 — same-currency enforced. */
export function compare(a: Money, b: Money): -1 | 0 | 1 {
  assertSameCurrency(a, b);
  return a.amountMinor < b.amountMinor
    ? -1
    : a.amountMinor > b.amountMinor
      ? 1
      : 0;
}

export function equals(a: Money, b: Money): boolean {
  return compare(a, b) === 0;
}

/**
 * Rescale a minor-unit integer between exponents — the per-component
 * precision primitive `15` §1 makes an engine input.
 *
 * `toExponent > fromExponent` is an exact multiply. Rounding only applies
 * on downscale:
 * - `truncate` — toward zero
 * - `half-up` — ties away from zero (payroll-common convention)
 * - `half-even` — ties to even (banker's)
 */
export function rescaleMinorUnits(
  amountMinor: bigint,
  fromExponent: number,
  toExponent: number,
  mode: RoundingMode = "half-up",
): bigint {
  if (
    !Number.isInteger(fromExponent) ||
    !Number.isInteger(toExponent) ||
    fromExponent < 0 ||
    toExponent < 0
  ) {
    throw new RangeError("Exponents must be non-negative integers");
  }
  if (fromExponent === toExponent) return amountMinor;
  if (toExponent > fromExponent) {
    return amountMinor * 10n ** BigInt(toExponent - fromExponent);
  }
  const factor = 10n ** BigInt(fromExponent - toExponent);
  const quotient = amountMinor / factor; // truncates toward zero
  const remainder = amountMinor % factor; // sign follows the dividend
  if (remainder === 0n || mode === "truncate") return quotient;
  const step = amountMinor < 0n ? -1n : 1n;
  const twice = (remainder < 0n ? -remainder : remainder) * 2n;
  if (twice > factor) return quotient + step;
  if (twice < factor) return quotient;
  if (mode === "half-up") return quotient + step;
  // half-even: exactly .5 — round to an even quotient
  return quotient % 2n === 0n ? quotient : quotient + step;
}

/**
 * Parse a decimal major-unit string (`"-1234.56"`) into `Money`.
 *
 * Excess fractional digits round per `mode` (default `half-up`); fewer
 * digits than the currency exponent are zero-padded. Throws `RangeError`
 * on malformed input.
 */
export function fromMajor(
  major: string,
  currencyCode: CurrencyCode,
  mode: RoundingMode = "half-up",
): Money {
  const match = /^(-?)(\d+)(?:\.(\d+))?$/.exec(major.trim());
  if (!match) {
    throw new RangeError(`Malformed major-unit amount: ${major}`);
  }
  const [, sign = "", intPart = "0", fracPart = ""] = match;
  const exponent = minorUnitsOf(currencyCode);
  const scaleExponent = Math.max(exponent, fracPart.length);
  const digits = intPart + fracPart.padEnd(scaleExponent, "0");
  const raw = BigInt(digits) * (sign === "-" ? -1n : 1n);
  return {
    amountMinor: rescaleMinorUnits(raw, scaleExponent, exponent, mode),
    currencyCode,
  };
}

/**
 * Exact decimal major-unit string — sign preserved, always `exponent`
 * fractional digits. `"0.05"` not `"0.050000"`; JPY has no fraction.
 */
export function toMajorString({ amountMinor, currencyCode }: Money): string {
  const exponent = minorUnitsOf(currencyCode);
  const negative = amountMinor < 0n;
  const digits = (negative ? -amountMinor : amountMinor)
    .toString()
    .padStart(exponent + 1, "0");
  const sign = negative ? "-" : "";
  if (exponent === 0) return sign + digits;
  return `${sign}${digits.slice(0, -exponent)}.${digits.slice(-exponent)}`;
}
