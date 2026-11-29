import {
  createTranslator,
  formatDate,
  formatLocalDate,
  toLocalDate,
  toTimeZone,
  type Locale,
  type TimeZone,
} from "@myofficehrm/types";

import { en } from "./en";

/**
 * The app's i18n seam (P3-T9 — spec `02` §8): every user-facing string
 * on the leave/notifications surfaces resolves through `t(key)`,
 * backed by `packages/types`' `createTranslator` (`{{param}}`
 * interpolation + `Intl.PluralRules`). Today a single `en` dictionary;
 * a future locale negotiation swaps the dictionary, not the call
 * sites.
 *
 * Business dates render through `packages/types`' formatters only —
 * `formatLocalDate` for calendar labels (a LocalDate is a calendar
 * label, never an instant — UTC-anchored so the day can't slip),
 * `formatDate` for instants rendered in the VIEWER's zone.
 */
export const locale: Locale = "en";

export const t = createTranslator(en, locale);

/** The viewer's zone — instants (createdAt/decidedAt) read in the
 *  zone the reader sits in; the host's resolved IANA name with a UTC
 *  fallback for exotic runtimes. */
export const viewerZone: TimeZone = (() => {
  try {
    return toTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return toTimeZone("UTC");
  }
})();

/** A `YYYY-MM-DD` business date → a short calendar label ("4 Mar 2026"). */
export function formatBizDate(
  iso: string,
  options?: Intl.DateTimeFormatOptions,
): string {
  return formatLocalDate(toLocalDate(iso), locale, {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...options,
  });
}

/** `[start, end]` rendered compactly — one date when the range is a
 *  single day. */
export function formatBizRange(start: string, end: string): string {
  return start === end
    ? formatBizDate(start)
    : `${formatBizDate(start)} – ${formatBizDate(end)}`;
}

/** An ISO instant → "4 Mar 2026, 14:32" in the viewer's zone. */
export function formatInstant(iso: string): string {
  return formatDate(new Date(iso), locale, {
    timeZone: viewerZone,
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const RELATIVE_STEPS: {
  /** The bucket's upper bound in seconds. */
  seconds: number;
  unit: Intl.RelativeTimeFormatUnit;
  /** The unit's own size — the divisor, NOT the bucket bound (a 2-hour-old
   *  stamp divides by 3600, not the 86400 limit — else it reads "this
   *  hour"). */
  unitSeconds: number;
}[] = [
  { seconds: 60, unit: "second", unitSeconds: 1 },
  { seconds: 3600, unit: "minute", unitSeconds: 60 },
  { seconds: 86400, unit: "hour", unitSeconds: 3600 },
  { seconds: 604800, unit: "day", unitSeconds: 86400 },
  { seconds: 2629800, unit: "week", unitSeconds: 604800 },
  { seconds: 31557600, unit: "month", unitSeconds: 2629800 },
  { seconds: Number.POSITIVE_INFINITY, unit: "year", unitSeconds: 31557600 },
];

const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

/** "2 hours ago" — the feed-row timestamp style. Past ~a month the
 *  absolute `formatInstant` reads better; callers choose. */
export function formatRelativeTime(iso: string): string {
  const deltaSeconds = Math.round(
    (new Date(iso).getTime() - Date.now()) / 1000,
  );
  const step = RELATIVE_STEPS.find((s) => Math.abs(deltaSeconds) < s.seconds)!;
  return relative.format(
    Math.trunc(deltaSeconds / step.unitSeconds),
    step.unit,
  );
}
