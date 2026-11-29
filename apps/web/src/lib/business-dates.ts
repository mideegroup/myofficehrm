import { instantToLocalDate, type LocalDate } from "@myofficehrm/types";

import { viewerZone } from "../i18n";

/**
 * `Date` ↔ business-date (`YYYY-MM-DD`) conversion — the DatePicker's
 * local-midnight `Date` carries the calendar day the user picked;
 * `instantToLocalDate` reads it back in the same zone so no day slips.
 * The wire's LocalDate strings never build `Date`s from raw UTC
 * parsing (a `new Date("2026-03-04")` is UTC-midnight — wrong day in
 * negative-offset zones), so the picker value is reconstructed by
 * parts.
 */
export function bizDateFromPicker(d: Date): string {
  return instantToLocalDate(d, viewerZone) as string;
}

/** `YYYY-MM-DD` → a local-midnight `Date` for the DatePicker. */
export function pickerDateFromBiz(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/** Today's business date (`YYYY-MM-DD`) in the viewer's zone — the
 *  client's best guess; the server's per-employee `businessTodayFor`
 *  remains authoritative on every write. */
export function todayBiz(): string {
  return instantToLocalDate(new Date(), viewerZone) as string;
}

/** `[first, last]` business dates of the month containing `anchor`
 *  (`YYYY-MM-DD`) — the team-calendar window. */
export function monthBounds(anchor: string): { from: string; to: string } {
  const [y, m] = anchor.split("-").map(Number);
  const last = new Date(y ?? 1970, m ?? 1, 0).getDate();
  const mm = String(m ?? 1).padStart(2, "0");
  return {
    from: `${y}-${mm}-01`,
    to: `${y}-${mm}-${String(last).padStart(2, "0")}`,
  };
}

/** Shift a `YYYY-MM-DD` anchor by whole months, staying on the 1st. */
export function shiftMonth(anchor: string, delta: number): string {
  const [y, m] = anchor.split("-").map(Number);
  const d = new Date(y ?? 1970, (m ?? 1) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-01`;
}

export type { LocalDate };
