import { describe, expect, it } from "vitest";

import {
  addLocalDays,
  businessDateToInstantRange,
  instantToLocalDate,
  isLocalDate,
  isLocalTime,
  isTimeZone,
  localDateTimeToInstant,
  toLocalDate,
  toLocalTime,
  todayIn,
  toTimeZone,
} from "./business-date.js";

const NY = toTimeZone("America/New_York"); // DST: EST(-5) ↔ EDT(-4)
const COLOMBO = toTimeZone("Asia/Colombo"); // +5:30, no DST — control zone
const UTC = toTimeZone("UTC");
const APIA = toTimeZone("Pacific/Apia"); // skipped 2011-12-30 entirely
const BERLIN = toTimeZone("Europe/Berlin"); // DST: CET(+1) ↔ CEST(+2)
const LORD_HOWE = toTimeZone("Australia/Lord_Howe"); // DST: 30-minute shifts

describe("validators", () => {
  it("accepts real calendar dates only", () => {
    expect(isLocalDate("2024-02-29")).toBe(true); // leap
    expect(isLocalDate("2023-02-29")).toBe(false); // not leap
    expect(isLocalDate("2024-13-01")).toBe(false);
    expect(isLocalDate("2024-00-10")).toBe(false);
    expect(isLocalDate("2024-04-31")).toBe(false); // April has 30 days
    expect(isLocalDate("2024-3-5")).toBe(false); // must be zero-padded
    expect(isLocalDate("15/03/2024")).toBe(false);
    expect(() => toLocalDate("2023-02-29")).toThrow(RangeError);
    expect(toLocalDate("2024-02-29")).toBe("2024-02-29");
  });

  it("accepts wallclock times only", () => {
    expect(isLocalTime("00:00")).toBe(true);
    expect(isLocalTime("23:59")).toBe(true);
    expect(isLocalTime("12:34:56.789")).toBe(true);
    expect(isLocalTime("24:00")).toBe(false);
    expect(isLocalTime("12:60")).toBe(false);
    expect(isLocalTime("12:34:60")).toBe(false);
    expect(isLocalTime("7:30")).toBe(false); // zero-padded
    expect(() => toLocalTime("24:00")).toThrow(RangeError);
  });

  it("accepts IANA zones, rejects invented ones", () => {
    expect(isTimeZone("America/New_York")).toBe(true);
    expect(isTimeZone("Asia/Colombo")).toBe(true);
    expect(isTimeZone("UTC")).toBe(true);
    expect(isTimeZone("Not/AZone")).toBe(false);
    expect(isTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isTimeZone("GMT+25:00")).toBe(false);
    expect(() => toTimeZone("Not/AZone")).toThrow(RangeError);
  });

  it("rejects UTC-offset strings — they are not IANA zones", () => {
    // Runtimes ≥ ES2024 accept offsets in the DateTimeFormat ctor, but
    // `03` §10 stores owner IANA zones only (Location.timezone).
    for (const offset of ["+05:30", "+0530", "+05", "-08:00", "+05:30:00"]) {
      expect(isTimeZone(offset)).toBe(false);
    }
    expect(() => toTimeZone("+05:30")).toThrow(RangeError);
    // Real IANA names — including aliases Intl canonicalizes — stay true.
    expect(isTimeZone("Europe/Berlin")).toBe(true);
    expect(isTimeZone("GMT")).toBe(true);
  });
});

describe("instantToLocalDate", () => {
  it("reads the same instant as different dates across zones", () => {
    const at = new Date("2024-03-15T01:00:00.000Z");
    expect(instantToLocalDate(at, NY)).toBe("2024-03-14"); // 21:00 EDT
    expect(instantToLocalDate(at, COLOMBO)).toBe("2024-03-15"); // 06:30 +5:30
    expect(instantToLocalDate(at, UTC)).toBe("2024-03-15");
  });

  it("crosses midnight boundaries in both directions", () => {
    expect(instantToLocalDate(new Date("2024-03-15T04:30:00.000Z"), NY)).toBe(
      "2024-03-15", // 00:30 EDT — just past local midnight
    );
    expect(
      instantToLocalDate(new Date("2024-03-15T23:30:00.000Z"), COLOMBO),
    ).toBe(
      "2024-03-16", // 05:00 next day at +5:30
    );
    expect(
      instantToLocalDate(new Date("2024-03-15T18:29:59.999Z"), COLOMBO),
    ).toBe(
      "2024-03-15", // 23:59:59.999 — still the same local date
    );
  });
});

describe("todayIn", () => {
  it("resolves 'today' in the owner zone, not the host TZ", () => {
    const at = new Date("2024-03-15T01:00:00.000Z");
    expect(todayIn(NY, at)).toBe("2024-03-14");
    expect(todayIn(COLOMBO, at)).toBe("2024-03-15");
  });
});

describe("businessDateToInstantRange", () => {
  it("spans a plain 24h day in a non-DST zone", () => {
    const r = businessDateToInstantRange(toLocalDate("2024-03-15"), COLOMBO);
    expect(r.start.toISOString()).toBe("2024-03-14T18:30:00.000Z");
    expect(r.end.toISOString()).toBe("2024-03-15T18:30:00.000Z");
    expect(r.end.getTime() - r.start.getTime()).toBe(24 * 3_600_000);
  });

  it("compresses to 23h on the US spring-forward date", () => {
    // 2024-03-10: EST→EDT at 02:00 local (07:00Z); the day is 23 hours.
    const r = businessDateToInstantRange(toLocalDate("2024-03-10"), NY);
    expect(r.start.toISOString()).toBe("2024-03-10T05:00:00.000Z"); // 00:00 EST
    expect(r.end.toISOString()).toBe("2024-03-11T04:00:00.000Z"); // 00:00 EDT
    expect(r.end.getTime() - r.start.getTime()).toBe(23 * 3_600_000);
  });

  it("stretches to 25h on the US fall-back date", () => {
    // 2024-11-03: EDT→EST at 02:00 local (06:00Z); the day is 25 hours.
    const r = businessDateToInstantRange(toLocalDate("2024-11-03"), NY);
    expect(r.start.toISOString()).toBe("2024-11-03T04:00:00.000Z"); // 00:00 EDT
    expect(r.end.toISOString()).toBe("2024-11-04T05:00:00.000Z"); // 00:00 EST
    expect(r.end.getTime() - r.start.getTime()).toBe(25 * 3_600_000);
  });

  it("spans a plain 24h day in NY away from transitions", () => {
    const r = businessDateToInstantRange(toLocalDate("2024-06-15"), NY);
    expect(r.start.toISOString()).toBe("2024-06-15T04:00:00.000Z");
    expect(r.end.toISOString()).toBe("2024-06-16T04:00:00.000Z");
    expect(r.end.getTime() - r.start.getTime()).toBe(24 * 3_600_000);
  });

  it("collapses to an empty range for a skipped date (Apia 2011-12-30)", () => {
    // Pacific/Apia jumped 2011-12-29T24:00 −10 → 2011-12-31T00:00 +14;
    // 2011-12-30 never existed there.
    const r = businessDateToInstantRange(toLocalDate("2011-12-30"), APIA);
    expect(r.start.toISOString()).toBe("2011-12-30T10:00:00.000Z");
    expect(r.start.getTime()).toBe(r.end.getTime());
  });
});

describe("localDateTimeToInstant — transition-edge wallclocks", () => {
  it("rolls a nonexistent wallclock forward past the spring-forward gap", () => {
    // 2024-03-10 02:30 does not exist in NY; first valid reading is
    // 03:00 EDT = 07:00Z.
    const instant = localDateTimeToInstant(
      toLocalDate("2024-03-10"),
      NY,
      toLocalTime("02:30"),
    );
    expect(instant.toISOString()).toBe("2024-03-10T07:00:00.000Z");
  });

  it("resolves an ambiguous wallclock to the earliest instant", () => {
    // 2024-11-03 01:30 occurs twice: EDT (05:30Z) then EST (06:30Z).
    const instant = localDateTimeToInstant(
      toLocalDate("2024-11-03"),
      NY,
      toLocalTime("01:30"),
    );
    expect(instant.toISOString()).toBe("2024-11-03T05:30:00.000Z");
  });

  it("resolves an ambiguous wallclock to the earliest instant — positive-offset zone", () => {
    // 2025-10-26 02:30 in Berlin occurs twice: CEST+2 (00:30Z) then
    // CET+1 (01:30Z). The refinement used to converge onto the later
    // sample and never probe the earlier occurrence.
    const instant = localDateTimeToInstant(
      toLocalDate("2025-10-26"),
      BERLIN,
      toLocalTime("02:30"),
    );
    expect(instant.toISOString()).toBe("2025-10-26T00:30:00.000Z");
  });

  it("resolves a 30-minute overlap to the earliest instant — Lord Howe", () => {
    // 2025-04-06: Lord Howe falls back 02:00→01:30 (+11→+10:30), so
    // 01:45 occurs at 14:45Z then 15:15Z. Half-hour overlaps broke the
    // same convergence path.
    const instant = localDateTimeToInstant(
      toLocalDate("2025-04-06"),
      LORD_HOWE,
      toLocalTime("01:45"),
    );
    expect(instant.toISOString()).toBe("2025-04-05T14:45:00.000Z");
  });

  it("maps an unambiguous post-transition wallclock normally", () => {
    const instant = localDateTimeToInstant(
      toLocalDate("2024-11-03"),
      NY,
      toLocalTime("02:30"),
    );
    expect(instant.toISOString()).toBe("2024-11-03T07:30:00.000Z"); // 02:30 EST
  });

  it("converts seconds + fractional time exactly", () => {
    const instant = localDateTimeToInstant(
      toLocalDate("2024-03-15"),
      COLOMBO,
      toLocalTime("18:30:45.250"),
    );
    expect(instant.toISOString()).toBe("2024-03-15T13:00:45.250Z");
  });
});

describe("addLocalDays", () => {
  it("does leap-aware calendar arithmetic across months and years", () => {
    expect(addLocalDays(toLocalDate("2024-02-28"), 1)).toBe("2024-02-29");
    expect(addLocalDays(toLocalDate("2023-02-28"), 1)).toBe("2023-03-01");
    expect(addLocalDays(toLocalDate("2024-12-31"), 1)).toBe("2025-01-01");
    expect(addLocalDays(toLocalDate("2024-03-15"), -1)).toBe("2024-03-14");
    expect(addLocalDays(toLocalDate("2024-01-01"), -1)).toBe("2023-12-31");
    expect(addLocalDays(toLocalDate("2024-03-15"), 0)).toBe("2024-03-15");
  });
});
