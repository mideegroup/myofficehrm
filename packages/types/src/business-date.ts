/**
 * Business dates — owner-timezone calendar dates and their conversion to
 * UTC instants.
 *
 * Spec `03` §10 + `02` §8: all timestamps are `timestamptz` (UTC instants
 * — `Date` here); business dates carry the OWNING entity's timezone
 * (Location.timezone / LegalEntity.timezone). The zone is therefore an
 * explicit argument on every API below — never the ambient host TZ.
 * Attendance, leave and payroll are timezone-sensitive by nature; a wrong
 * offset is a defect factory, so DST boundaries are tested hard
 * (business-date.test.ts).
 *
 * Zero runtime deps: conversion uses `Intl.DateTimeFormat` parts-
 * extraction — the standard no-library zoned-time algorithm. Temporal is
 * the intended migration target once it lands stable in Node; this API
 * surface (explicit zone, calendar-date type, instant ranges) is designed
 * to map onto it.
 */

import type { Brand } from "./ids.js";

/** ISO-8601 calendar date `"YYYY-MM-DD"` — no time, no offset. */
export type LocalDate = string & Brand<"LocalDate">;

/** Wallclock time `"HH:mm"` / `"HH:mm:ss"` / `"HH:mm:ss.fff"` — no offset. */
export type LocalTime = string & Brand<"LocalTime">;

/** IANA time-zone identifier (`"Asia/Colombo"`, `"America/New_York"`). */
export type TimeZone = string & Brand<"TimeZone">;

/** Half-open `[start, end)` UTC bounds of a business date in its zone. */
export interface InstantRange {
  readonly start: Date;
  readonly end: Date;
}

const LOCAL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/;

/** `Date.UTC` treats years 0–99 as 1900+x — this one doesn't. The bias is
 * removed from the NORMALIZED year so day/month overflow still rolls
 * correctly (e.g. year-5 Dec 32 → year-6 Jan 1, not year-5 Jan 1). */
function utcMillis(
  year: number,
  month: number,
  day: number,
  hour = 0,
  minute = 0,
  second = 0,
  millisecond = 0,
): number {
  const d = new Date(
    Date.UTC(year, month - 1, day, hour, minute, second, millisecond),
  );
  if (year >= 0 && year <= 99) {
    d.setUTCFullYear(d.getUTCFullYear() - 1900);
  }
  return d.getTime();
}

function daysInMonth(year: number, month: number): number {
  return new Date(utcMillis(year, month + 1, 0)).getUTCDate();
}

export function isLocalDate(value: string): value is LocalDate {
  const m = LOCAL_DATE_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  return (
    month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month)
  );
}

export function toLocalDate(value: string): LocalDate {
  if (!isLocalDate(value)) {
    throw new RangeError(`Malformed calendar date (want YYYY-MM-DD): ${value}`);
  }
  return value;
}

export function isLocalTime(value: string): value is LocalTime {
  const m = LOCAL_TIME_RE.exec(value);
  if (!m) return false;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  const second = Number(m[3] ?? "0");
  return hour < 24 && minute < 60 && second < 60;
}

export function toLocalTime(value: string): LocalTime {
  if (!isLocalTime(value)) {
    throw new RangeError(
      `Malformed wallclock time (want HH:mm[:ss[.fff]]): ${value}`,
    );
  }
  return value;
}

/** ECMA-402 UTC-offset strings (`+05`, `+0530`, `+05:30[:ss[.fff]]`) —
 *  the DateTimeFormat constructor accepts them on runtimes ≥ ES2024 and
 *  `resolvedOptions().timeZone` echoes them back normalized to `±HH:MM`.
 *  They are NOT IANA zones: spec `03` §10 stores the owning entity's
 *  named zone (`Location.timezone` = `"Asia/Colombo"`), never an offset. */
const RESOLVED_OFFSET_RE = /^[+-]\d{2}:\d{2}/;

export function isTimeZone(value: string): value is TimeZone {
  try {
    const resolved = new Intl.DateTimeFormat("en-US", {
      timeZone: value,
    }).resolvedOptions().timeZone;
    return !RESOLVED_OFFSET_RE.test(resolved);
  } catch {
    return false;
  }
}

export function toTimeZone(value: string): TimeZone {
  if (!isTimeZone(value)) {
    throw new RangeError(`Unknown IANA time zone: ${value}`);
  }
  return value;
}

interface LocalDateFields {
  year: number;
  month: number;
  day: number;
}

function parseLocalDate(date: LocalDate): LocalDateFields {
  const m = LOCAL_DATE_RE.exec(date);
  if (!m) throw new RangeError(`Malformed calendar date: ${date}`);
  return { year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) };
}

interface LocalTimeFields {
  hour: number;
  minute: number;
  second: number;
  millisecond: number;
}

function parseLocalTime(time: LocalTime): LocalTimeFields {
  const m = LOCAL_TIME_RE.exec(time);
  if (!m) throw new RangeError(`Malformed wallclock time: ${time}`);
  return {
    hour: Number(m[1]),
    minute: Number(m[2]),
    second: Number(m[3] ?? "0"),
    // ".5" means 500ms — pad fraction digits to milliseconds.
    millisecond: Number((m[4] ?? "0").padEnd(3, "0")),
  };
}

interface ZonedParts extends LocalDateFields, LocalTimeFields {}

// formatToParts is the standard no-library zoned-time extraction; the
// formatter is expensive to build, so cache one per zone. `h23` gives
// 00–23 hours (no "24" midnight quirk); `fractionalSecondDigits` keeps
// odd historical offsets (e.g. pre-1900 LMT like +5:19:24) exact.
const formatters = new Map<TimeZone, Intl.DateTimeFormat>();

function partsFormatter(zone: TimeZone): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      fractionalSecondDigits: 3,
    });
    formatters.set(zone, f);
  }
  return f;
}

function zonedParts(instant: Date, zone: TimeZone): ZonedParts {
  const values: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of partsFormatter(zone).formatToParts(instant)) {
    values[part.type] = part.value;
  }
  const parts = {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    // ICU quirk guard: "24" for midnight normalizes to 0 (h23 makes this
    // unreachable on modern runtimes; kept so older ICU can't leak it).
    hour: values.hour === "24" ? 0 : Number(values.hour),
    minute: Number(values.minute),
    second: Number(values.second),
    millisecond: Number(values.fractionalSecond ?? "0"),
  };
  if (Object.values(parts).some((n) => !Number.isFinite(n))) {
    throw new RangeError(`Incomplete Intl parts for zone ${zone}`);
  }
  return parts;
}

function partsAsUtcMillis(p: ZonedParts): number {
  return utcMillis(
    p.year,
    p.month,
    p.day,
    p.hour,
    p.minute,
    p.second,
    p.millisecond,
  );
}

/** Offset of `zone` ahead of UTC (ms) at `instant` — i.e. local − UTC. */
function offsetMsAt(instant: number, zone: TimeZone): number {
  return Math.round(
    partsAsUtcMillis(zonedParts(new Date(instant), zone)) - instant,
  );
}

const MINUTE_MS = 60_000;
// Date-line skips reach 24h (Pacific/Apia jumped 2011-12-30 entirely).
const MAX_GAP_SCAN_MS = 26 * 60 * MINUTE_MS;

// Granularity of the offset enumeration in localDateTimeToInstant. A
// distinct offset could hide only between two transitions inside one
// probe step that also produces a valid candidate. No sub-30-minute
// transition pairs exist in the domain this type serves — owner-
// timezone business dates, i.e. modern tzdb rules (~post-1970; deep-
// historical zones had closer-spaced LMT transitions, outside scope)
// — so 30 min is safely exhaustive here.
const OFFSET_PROBE_STEP_MS = 30 * MINUTE_MS;

/**
 * First instant whose local reading in `zone` is ≥ `targetUtc` — the
 * resolution for a wallclock that does not exist (spring-forward gap,
 * skipped calendar date). Scans forward from a point known to read
 * before the target, then binary-refines to the transition instant.
 */
function firstInstantAtOrAfter(
  targetUtc: number,
  start: number,
  zone: TimeZone,
): number {
  let lo = Math.round(start);
  // Candidates can land past the target (offset sampling crosses the
  // transition); rewind until `lo` reads strictly before it.
  while (partsAsUtcMillis(zonedParts(new Date(lo), zone)) >= targetUtc) {
    lo -= 30 * MINUTE_MS;
  }
  let hi = lo;
  let found = false;
  for (let scanned = 0; scanned <= MAX_GAP_SCAN_MS; scanned += MINUTE_MS) {
    hi = lo + scanned;
    if (partsAsUtcMillis(zonedParts(new Date(hi), zone)) >= targetUtc) {
      found = true;
      break;
    }
  }
  if (!found) {
    throw new RangeError(
      `No valid instant found within 26h — unexpected zone data for ${zone}`,
    );
  }
  while (hi - lo > 1) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (partsAsUtcMillis(zonedParts(new Date(mid), zone)) >= targetUtc) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return hi;
}

/**
 * Convert a local wallclock (date + optional time, default midnight) in
 * `zone` to a UTC instant.
 *
 * Ambiguous wallclocks (fall-back overlap — the wall time exists twice)
 * resolve to the EARLIEST instant. Nonexistent wallclocks (spring-forward
 * gap, skipped dates) resolve to the first valid instant at-or-after.
 */
export function localDateTimeToInstant(
  date: LocalDate,
  zone: TimeZone,
  time: LocalTime = toLocalTime("00:00"),
): Date {
  const d = parseLocalDate(date);
  const t = parseLocalTime(time);
  const targetUtc = utcMillis(
    d.year,
    d.month,
    d.day,
    t.hour,
    t.minute,
    t.second,
    t.millisecond,
  );
  // Candidate instants for a wallclock are fixed points c = target −
  // offset(c). The multi-pass refinement below converges onto ONE of
  // them — whichever side of a transition its samples land on — and can
  // miss the earlier occurrence of an ambiguous wallclock entirely
  // (verified: `('2025-10-26','Europe/Berlin','02:30')` converged to the
  // CET instant 01:30Z and never sampled the CEST one at 00:30Z;
  // Australia/Lord_Howe's 30-minute overlap failed the same way).
  const t1 = targetUtc - offsetMsAt(targetUtc, zone);
  const t2 = targetUtc - offsetMsAt(t1, zone);
  const t3 = targetUtc - offsetMsAt(t2, zone);
  // So: enumerate every offset the zone carried in the ±26h window
  // around the candidates (the same bound as the gap scan — no wider
  // backward shift exists in tzdb), form the fixed point for each
  // distinct offset, and keep every one that reads back as the target.
  const scanLo = Math.min(t1, t2, t3) - MAX_GAP_SCAN_MS;
  const scanHi = Math.max(t1, t2, t3) + MAX_GAP_SCAN_MS;
  const offsets = new Set<number>();
  let prev = offsetMsAt(scanLo, zone);
  offsets.add(prev);
  for (
    let probe = scanLo + OFFSET_PROBE_STEP_MS;
    probe <= scanHi;
    probe += OFFSET_PROBE_STEP_MS
  ) {
    const off = offsetMsAt(probe, zone);
    if (off !== prev) offsets.add((prev = off));
  }
  const candidates = new Set<number>([t1, t2, t3]);
  for (const off of offsets) candidates.add(targetUtc - off);
  const valid = [...candidates].filter(
    (c) => partsAsUtcMillis(zonedParts(new Date(c), zone)) === targetUtc,
  );
  if (valid.length > 0) {
    return new Date(Math.min(...valid));
  }
  return new Date(firstInstantAtOrAfter(targetUtc, Math.min(t1, t2, t3), zone));
}

/**
 * UTC bounds `[start, end)` of the calendar `date` as a business date in
 * `zone` — the `03` §10 owner-timezone conversion point. DST days are 23h
 * or 25h; a skipped date (Apia 2011-12-30) collapses to an empty range.
 */
export function businessDateToInstantRange(
  date: LocalDate,
  zone: TimeZone,
): InstantRange {
  return {
    start: localDateTimeToInstant(date, zone),
    end: localDateTimeToInstant(addLocalDays(date, 1), zone),
  };
}

/** UTC instant → the calendar date that instant reads in `zone`. */
export function instantToLocalDate(instant: Date, zone: TimeZone): LocalDate {
  const p = zonedParts(instant, zone);
  const yyyy = String(p.year).padStart(4, "0");
  const mm = String(p.month).padStart(2, "0");
  const dd = String(p.day).padStart(2, "0");
  return toLocalDate(`${yyyy}-${mm}-${dd}`);
}

/** "Today" as a calendar date in `zone` at instant `at` (default: now). */
export function todayIn(zone: TimeZone, at: Date = new Date()): LocalDate {
  return instantToLocalDate(at, zone);
}

/** Calendar arithmetic on `LocalDate` — normalizes across month/year. */
export function addLocalDays(date: LocalDate, days: number): LocalDate {
  const d = parseLocalDate(date);
  const shifted = new Date(utcMillis(d.year, d.month, d.day + days));
  const yyyy = String(shifted.getUTCFullYear()).padStart(4, "0");
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(shifted.getUTCDate()).padStart(2, "0");
  return toLocalDate(`${yyyy}-${mm}-${dd}`);
}
