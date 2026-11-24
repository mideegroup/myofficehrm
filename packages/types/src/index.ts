/**
 * Shared domain primitives — spec `02` §8 (Phase-0 utilities:
 * timestamps, money, i18n), `03` §10 (column conventions:
 * `amountMinor`+`currencyCode`, `timestamptz`, owner-timezone business dates),
 * `15` §1 (rounding strategy, minor-unit rules, conversion point).
 *
 * Types + pure functions only — no domain entities, no runtime schema,
 * no date library. Temporal is the intended migration path for the
 * zoned-time internals once it lands stable in Node.
 */
export * from "./ids.js";
export * from "./money.js";
export * from "./business-date.js";
export * from "./i18n.js";
