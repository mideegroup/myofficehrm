import { z } from "zod";

import { isTimeZone } from "@myofficehrm/types";

import { validationFailed } from "../../shared/auth/errors.js";

/**
 * Org request DTOs (P2-T5, spec 13 §5 + employee-core §10) — zod at the
 * controller edge, same convention as `platform/auth/auth.dto.ts`.
 *
 * Nullable-ref convention: `undefined` = field absent (leave unchanged
 * on PATCH), explicit `null` = clear the reference. The normalized-code
 * unique lives in the schema (generated column) — bodies carry the
 * verbatim `code`; the DB binds the normal form.
 */
// UUIDs canonicalize to lowercase — PostgreSQL resolves every spelling
// to the same value, so keeping the caller's casing would let
// mixed-case ids evade the service's string-compare invariant checks
// (self-parent, cycle walks, code-holder exclusion).
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const codeField = z.string().trim().min(1).max(64);
const nameField = z.string().trim().min(1).max(200);
const countryField = z.string().trim().min(2).max(64);
// A timezone is a NAMED IANA zone ("Asia/Colombo") — the §5.2 business-
// date chain resolves leave/attendance "today" through these values, so
// free text can't be stored: offsets like "UTC+05:30" and typos reject
// at the write edge instead of breaking every downstream evaluation.
const tzField = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(
    (v): boolean => isTimeZone(v),
    "must be a named IANA time zone (e.g. Asia/Colombo)",
  );
const nullableRef = uuid.nullable().optional();

export const listQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  active: z.enum(["true", "false"]).optional(),
  /** §10's lifecycle view — absent = the live List view. */
  view: z.enum(["list", "archived", "purged"]).optional(),
  departmentId: uuid.optional(),
  calendarId: uuid.optional(),
});
export type ListQuery = z.infer<typeof listQuery>;

export const uuidParam = uuid;

// ── Lifecycle transitions (03 §10 — the four-state model) ───────────
//
// Route params carry the REST collection name the org surface exposes
// (`/org/<collection>/:id/<verb>`); the service maps it to the entity
// descriptor set. Archived rows move only through these endpoints —
// PATCH can never write the lifecycle columns.
export const ORG_COLLECTIONS = [
  "legal-entities",
  "departments",
  "positions",
  "grades",
  "cost-centers",
  "locations",
  "work-schedules",
  "holiday-calendars",
  "holidays",
] as const;
export type OrgCollection = (typeof ORG_COLLECTIONS)[number];
export const collectionParam = z.enum(ORG_COLLECTIONS);

/** Bulk restore — the UI's prompted target status lands on `active`. */
export const bulkRestoreBody = z.object({
  ids: z.array(uuid).min(1).max(500),
  active: z.boolean(),
});
export type BulkRestoreBody = z.infer<typeof bulkRestoreBody>;

/** §10: purge carries a REASON — audit payload, never a column. The
 *  field must be PRESENT (a missing key is a shape failure), but blank
 *  passes through to the service: the domain rule is "non-empty
 *  reason" → ORG_PURGE_REASON_REQUIRED, not a shape rejection. */
export const purgeBody = z.object({
  reason: z.string().trim().max(500),
});
export type PurgeBody = z.infer<typeof purgeBody>;

// ── Legal entities ──────────────────────────────────────────────────

export const legalEntityCreateBody = z.object({
  name: nameField,
  code: codeField,
  businessRegistrationNumber: z.string().trim().max(64).optional(),
  taxNumber: z.string().trim().max(64).optional(),
  logoFileObjectId: uuid.optional(),
  country: countryField,
  currencyCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, "ISO-4217 3-letter code"),
  timezone: tzField,
  parentEntityId: nullableRef,
  active: z.boolean().optional(),
});
export const legalEntityPatchBody = legalEntityCreateBody.partial();

// ── Departments ─────────────────────────────────────────────────────

export const departmentCreateBody = z.object({
  legalEntityId: nullableRef,
  name: nameField,
  code: codeField,
  parentDepartmentId: nullableRef,
  managerId: nullableRef,
  active: z.boolean().optional(),
});
export const departmentPatchBody = departmentCreateBody.partial();

// ── Grades ──────────────────────────────────────────────────────────

export const gradeCreateBody = z.object({
  name: nameField,
  rank: z.number().int().min(0).max(1000),
  active: z.boolean().optional(),
});
export const gradePatchBody = gradeCreateBody.partial();

// ── Positions ───────────────────────────────────────────────────────

export const positionCreateBody = z.object({
  title: nameField,
  code: codeField,
  departmentId: nullableRef,
  gradeId: nullableRef,
  active: z.boolean().optional(),
});
export const positionPatchBody = positionCreateBody.partial();

// ── Cost centers ────────────────────────────────────────────────────

export const costCenterCreateBody = z.object({
  code: codeField,
  name: nameField,
  legalEntityId: nullableRef,
  active: z.boolean().optional(),
});
export const costCenterPatchBody = costCenterCreateBody.partial();

// ── Locations ───────────────────────────────────────────────────────

export const locationCreateBody = z.object({
  name: nameField,
  code: codeField,
  country: countryField,
  timezone: tzField,
  address: z.string().trim().max(400).optional(),
  active: z.boolean().optional(),
});
export const locationPatchBody = locationCreateBody.partial();

// ── Work schedules ──────────────────────────────────────────────────

/**
 * `weeklyPattern` day keys: `0`–`6` (0=Sunday — the PG `dow`/JS
 * convention) or named (`sun`–`sat` / full names, case-insensitive).
 * Values are non-negative hours per day (≤24 — a day has 24).
 * `hoursPerWeek` SHOULD equal the pattern sum — §4.4 makes divergence a
 * consistency WARNING the service reports, never a hard constraint.
 */
export const weeklyPattern = z
  .record(z.string().min(1).max(9), z.number().min(0).max(24))
  .superRefine((pattern, ctx) => {
    const resolved = new Map<number, string>();
    for (const key of Object.keys(pattern)) {
      const idx = dayIndex(key);
      if (idx === undefined) {
        ctx.addIssue({
          code: "custom",
          message: `invalid day key '${key}' — 0–6 or a day name`,
          path: [key],
        });
        continue;
      }
      const prior = resolved.get(idx);
      if (prior !== undefined) {
        // `'1'` + `'mon'` name the same weekday — normalization would
        // overwrite one entry and silently discard the other's hours.
        ctx.addIssue({
          code: "custom",
          message:
            `'${key}' duplicates '${prior}' — one key per weekday ` +
            `(0–6 or a day name)`,
          path: [key],
        });
      } else {
        resolved.set(idx, key);
      }
    }
  });
export type WeeklyPattern = z.infer<typeof weeklyPattern>;

const DAY_KEYS: Record<string, number> = {
  "0": 0,
  "1": 1,
  "2": 2,
  "3": 3,
  "4": 4,
  "5": 5,
  "6": 6,
  sun: 0,
  sunday: 0,
  mon: 1,
  monday: 1,
  tue: 2,
  tuesday: 2,
  wed: 3,
  wednesday: 3,
  thu: 4,
  thursday: 4,
  fri: 5,
  friday: 5,
  sat: 6,
  saturday: 6,
};

function dayIndex(key: string): number | undefined {
  return DAY_KEYS[key.toLowerCase()];
}

/** Canonical form — `{"0".."6": hours}`, named keys folded to numbers. */
export function normalizeWeeklyPattern(
  pattern: WeeklyPattern,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, hours] of Object.entries(pattern)) {
    const idx = dayIndex(key);
    if (idx === undefined) continue;
    out[String(idx)] = hours;
  }
  return out;
}

export function patternHours(pattern: Record<string, number>): number {
  return Object.values(pattern).reduce((a, b) => a + b, 0);
}

export const workScheduleCreateBody = z.object({
  name: nameField,
  weeklyPattern,
  hoursPerWeek: z.number().min(0).max(168),
  timezone: tzField,
  active: z.boolean().optional(),
});
export const workSchedulePatchBody = workScheduleCreateBody.partial();

// ── Holiday calendars + holidays ────────────────────────────────────

export const holidayCalendarCreateBody = z.object({
  name: nameField,
  country: countryField,
  region: z.string().trim().max(64).optional(),
  active: z.boolean().optional(),
});
export const holidayCalendarPatchBody = holidayCalendarCreateBody.partial();

export const holidayCreateBody = z.object({
  calendarId: uuid,
  // A REAL calendar date — format-only regexes let 02-29 non-leap
  // through to a driver-level 500; iso.date validates the calendar.
  date: z.iso
    .date()
    .refine(
      (value) => !value.startsWith("0000-"),
      "Year must be greater than zero",
    ),
  name: nameField,
  type: z.string().trim().min(1).max(64),
  active: z.boolean().optional(),
});
export const holidayPatchBody = holidayCreateBody
  .omit({ calendarId: true })
  .partial();

// ── Parsers ─────────────────────────────────────────────────────────

/** Body validation → canon `VALIDATION_FAILED` (spec 13 §5). */
export function parseBody<S extends z.ZodType>(
  schema: S,
  body: unknown,
): z.output<S> {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw validationFailed(
      result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    );
  }
  return result.data;
}

export type LegalEntityCreateInput = z.infer<typeof legalEntityCreateBody>;
export type LegalEntityPatchInput = z.infer<typeof legalEntityPatchBody>;
export type DepartmentCreateInput = z.infer<typeof departmentCreateBody>;
export type DepartmentPatchInput = z.infer<typeof departmentPatchBody>;
export type GradeCreateInput = z.infer<typeof gradeCreateBody>;
export type GradePatchInput = z.infer<typeof gradePatchBody>;
export type PositionCreateInput = z.infer<typeof positionCreateBody>;
export type PositionPatchInput = z.infer<typeof positionPatchBody>;
export type CostCenterCreateInput = z.infer<typeof costCenterCreateBody>;
export type CostCenterPatchInput = z.infer<typeof costCenterPatchBody>;
export type LocationCreateInput = z.infer<typeof locationCreateBody>;
export type LocationPatchInput = z.infer<typeof locationPatchBody>;
export type WorkScheduleCreateInput = z.infer<typeof workScheduleCreateBody>;
export type WorkSchedulePatchInput = z.infer<typeof workSchedulePatchBody>;
export type HolidayCalendarCreateInput = z.infer<
  typeof holidayCalendarCreateBody
>;
export type HolidayCalendarPatchInput = z.infer<
  typeof holidayCalendarPatchBody
>;
export type HolidayCreateInput = z.infer<typeof holidayCreateBody>;
export type HolidayPatchInput = z.infer<typeof holidayPatchBody>;
