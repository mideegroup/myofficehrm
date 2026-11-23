/**
 * i18n scaffold — spec `02` §8: "i18n service: translations, date/number/
 * currency formatting, RTL-ready."
 *
 * Interface + a minimal honest engine — not a library. No catalog loading,
 * no message-format compilation, no plural-format DSL beyond
 * `Intl.PluralRules`; the real service lands with the app that consumes
 * it. Everything here is `Intl`-backed and zero-dependency.
 */

import type { LocalDate, TimeZone } from "./business-date.js";
import { minorUnitsOf, toMajorString, type Money } from "./money.js";

/** BCP-47 locale tag (`"en"`, `"si-LK"`, `"ar-SA"`). */
export type Locale = string;

export type TextDirection = "ltr" | "rtl";

/**
 * Format a UTC instant — `options.timeZone` is REQUIRED and carries the
 * owner's zone (`03` §10): business rendering never uses the ambient host
 * TZ. Pass any other `Intl.DateTimeFormatOptions` alongside it.
 */
export function formatDate(
  instant: Date,
  locale: Locale,
  options: Intl.DateTimeFormatOptions & { timeZone: TimeZone },
): string {
  return new Intl.DateTimeFormat(locale, options).format(instant);
}

/**
 * Format a calendar `LocalDate` — rendered in UTC so the day can't slip
 * (a business date is a calendar label, not an instant).
 */
export function formatLocalDate(
  date: LocalDate,
  locale: Locale,
  options?: Intl.DateTimeFormatOptions,
): string {
  const instant = new Date(`${date}T00:00:00.000Z`);
  return new Intl.DateTimeFormat(locale, {
    ...options,
    timeZone: "UTC",
  }).format(instant);
}

export function formatNumber(
  value: number | bigint,
  locale: Locale,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(locale, options).format(value);
}

/**
 * Format `Money` honouring the ISO-4217 minor-unit table (JPY → 0
 * decimals, BHD → 3) via the runtime's own `currency` digits.
 *
 * The major-unit value is passed as a decimal STRING: ECMA-402 reads
 * string operands as arbitrary-precision mathematical values
 * (`ToIntlMathematicalValue`) — no float rounding — so bigint-sourced
 * amounts stay exact. TS lib still types `format` as `number | bigint`,
 * so the signature is widened once below.
 */
export function formatCurrency(
  m: Money,
  locale: Locale,
  options?: Omit<Intl.NumberFormatOptions, "style" | "currency">,
): string {
  const fmt = new Intl.NumberFormat(locale, {
    // Fraction digits default to the MODEL's minor-unit table, not
    // ICU's currency digits: for MGA/MRU the model keeps exponent 2
    // (see the MINOR_UNITS note in money.ts) while ICU reports 0, which
    // truncated stored centi-units ("1.25" → "MGA 1"). Deliberate
    // deviation from CLDR, consistent with the arithmetic model.
    minimumFractionDigits: minorUnitsOf(m.currencyCode),
    maximumFractionDigits: minorUnitsOf(m.currencyCode),
    ...options,
    style: "currency",
    currency: m.currencyCode,
  });
  const formatExact = fmt.format.bind(fmt) as (
    value: number | bigint | string,
  ) => string;
  return formatExact(toMajorString(m));
}

// CLDR RTL scripts — the set a BCP-47 script subtag can carry today.
const RTL_SCRIPTS: ReadonlySet<string> = new Set([
  "Adlm",
  "Arab",
  "Armi",
  "Avst",
  "Chrs",
  "Cprt",
  "Hebr",
  "Hung",
  "Mand",
  "Mani",
  "Mend",
  "Merc",
  "Mero",
  "Narb",
  "Nbat",
  "Nkoo",
  "Orkh",
  "Palm",
  "Phlp",
  "Phlv",
  "Phnx",
  "Prti",
  "Rohg",
  "Samr",
  "Sarb",
  "Sogd",
  "Sogo",
  "Syrc",
  "Thaa",
  "Yezi",
]);

// RTL base languages consulted only when the script is still
// indeterminate after maximize(). Audited 2026-11-23: `ha`/`ku` were
// removed — Hausa is Latin (Boko) in common regions and Kurmanji
// Kurdish is Latin-script; CLDR likely-subtags maximizes both to
// `Latn`, so a bare-language guess would mislabel real locales
// (verified: `ha-NG`, `ku-TR` resolved rtl before the fix).
const RTL_LANGUAGES: ReadonlySet<string> = new Set([
  "ar",
  "arc",
  "ckb",
  "dv",
  "fa",
  "he",
  "ks",
  "nqo",
  "ps",
  "sd",
  "ug",
  "ur",
  "yi",
]);

/**
 * Text direction for `locale` — deterministic CLDR script/language sets
 * (spec `02` §8 "RTL-ready"). Script wins when present (`ar-Latn` →
 * ltr); absent a script subtag, CLDR likely-subtags data resolves the
 * locale's REAL script via `maximize()` (`ha-NG` → `Latn`, `sd` →
 * `Arab`) — direction is a property of the writing system, not the
 * bare language code.
 */
export function directionOf(locale: Locale): TextDirection {
  let language = "";
  let script: string | undefined;
  try {
    const parsed = new Intl.Locale(locale);
    language = parsed.language;
    script = parsed.script ?? parsed.maximize().script;
  } catch {
    const m = /^([a-zA-Z]{2,3})(?:-([a-zA-Z]{4}))?/.exec(locale);
    language = (m?.[1] ?? "").toLowerCase();
    const s = m?.[2];
    script = s
      ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()
      : undefined;
  }
  if (script !== undefined) {
    return RTL_SCRIPTS.has(script) ? "rtl" : "ltr";
  }
  return RTL_LANGUAGES.has(language) ? "rtl" : "ltr";
}

/** `Intl.PluralRules` selection categories. */
export type PluralCategory = "zero" | "one" | "two" | "few" | "many" | "other";

/** Pluralized entry — `other` is mandatory, the rest per-locale. */
export type PluralForms = Partial<
  Record<Exclude<PluralCategory, "other">, string>
> & { other: string };

export type DictionaryEntry = string | PluralForms;

/** `key → template` map — the reference catalog shape. */
export type TranslationDictionary = Record<string, DictionaryEntry>;

export type TranslateParams = Record<string, string | number | bigint>;

export type TranslateFn = (key: string, params?: TranslateParams) => string;

/**
 * `translate(key, params)` over a plain dictionary map — `{{param}}`
 * interpolation (numbers/bigints rendered locale-aware via
 * {@link formatNumber}) and `Intl.PluralRules`-driven pluralization.
 *
 * - `string` entries interpolate directly.
 * - `PluralForms` entries require `params.count`; the rule-selected form
 *   falls back to `other` when absent. `{{count}}` interpolates itself.
 * - A missing KEY returns the key (visible, greppable fallback); a
 *   missing PARAM leaves `{{name}}` literal so misses can't silently
 *   blank out.
 */
export function createTranslator(
  dictionary: TranslationDictionary,
  locale: Locale,
): TranslateFn {
  const pluralRules = new Intl.PluralRules(locale);
  const interpolate = (
    template: string,
    params: TranslateParams | undefined,
    count?: number | bigint,
  ): string =>
    template.replace(
      /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g,
      (placeholder, name: string) => {
        const raw =
          name === "count" && count !== undefined ? count : params?.[name];
        if (raw === undefined) return placeholder;
        return typeof raw === "string" ? raw : formatNumber(raw, locale);
      },
    );
  return (key, params) => {
    const entry = dictionary[key];
    if (entry === undefined) return key;
    if (typeof entry === "string") return interpolate(entry, params);
    const count = params?.count;
    if (typeof count !== "number" && typeof count !== "bigint") {
      throw new TypeError(`"${key}" is a pluralized key — pass params.count`);
    }
    // The count passes through UNCONVERTED — `select` and `format`
    // both accept bigint (ECMA-402), so a count past 2^53 keeps its
    // category and its exact digits (`9007199254740993n` →
    // "9,007,199,254,740,993", not the `Number()`-truncated "…992").
    // The `as number` cast widens the TS signature; runtimes lacking
    // the bigint `select` overload throw and degrade to the rounded
    // category below — interpolation stays exact either way.
    let category: PluralCategory;
    try {
      category = pluralRules.select(count as number);
    } catch {
      category = pluralRules.select(Number(count));
    }
    return interpolate(entry[category] ?? entry.other, params, count);
  };
}
