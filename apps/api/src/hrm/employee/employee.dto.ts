import { z } from "zod";

import { validationFailed } from "../../shared/auth/errors.js";
import { compensationBlock } from "./sensitive.dto.js";

/**
 * Employee request DTOs (P2-T6, spec 13 §5 + employee-core §§2–3, §10)
 * — zod at the controller edge, same convention as `org.dto.ts`.
 *
 * Nullable-ref convention: `undefined` = field absent (leave
 * unchanged), explicit `null` = clear the reference.
 *
 * What's deliberately NOT in any body: `status` and the denormalized
 * employment mirrors (`employeeNumber`, `legalEntityId`,
 * `departmentId`, `positionId`, `locationId`, `managerId` on the
 * employee row) — those move only through §3.2 lifecycle events /
 * the hire write path; a PATCH that could write them would be a
 * mirror-drift defect by construction.
 */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const codeField = z.string().trim().min(1).max(64);
const nameField = z.string().trim().min(1).max(200);
const optionalName = z.string().trim().max(200).nullable().optional();
const emailField = z.string().trim().email().max(320).nullable().optional();
const phoneField = z.string().trim().max(64).nullable().optional();
/** Business dates are ISO-8601 `YYYY-MM-DD` — no locale, no time. The
 *  round-trip check rejects impossible calendar dates (Feb 30, non-
 *  leap Feb 29): `new Date` normalizes them to a different string. */
const dateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected ISO-8601 YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "not a valid calendar date");
const nullableDate = dateField.nullable().optional();
const nullableRef = uuid.nullable().optional();

export const uuidParam = uuid;

export const listQuery = z.object({
  cursor: z.string().optional(),
  /** Directory search — case-insensitive substring over name, employee
   *  number and work email (the employees-page search box). */
  q: z.string().trim().min(1).max(200).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  /** Domain-state filter (the domain profile's `status`). */
  status: z.enum(["active", "onLeave", "suspended", "separated"]).optional(),
  /** §10's visibility view — absent = the live List view; `purged` is
   *  system-administrator-role-gated at the service. */
  view: z.enum(["list", "archived", "purged"]).optional(),
  managerId: uuid.optional(),
  departmentId: uuid.optional(),
});
export type ListQuery = z.infer<typeof listQuery>;

/** Bulk restore on a DOMAIN entity — `{ids}` only: `status` is
 *  domain-owned, so there is no prompted target to carry (the
 *  reference-entity `active` prompt does not exist here). */
export const bulkRestoreBody = z.object({
  ids: z.array(uuid).min(1).max(500),
});
export type BulkRestoreBody = z.infer<typeof bulkRestoreBody>;

export const purgeBody = z.object({
  reason: z.string().trim().max(500),
});
export type PurgeBody = z.infer<typeof purgeBody>;

// ── Hire (POST /employees — §3.2's hire event: creates Employee +
//    Employment + lifecycle row + outbox + audit in one tx) ──────────

/** The separation intent a historical record carries — how the period
 *  actually ended. Optional: absent fields default at the service to
 *  `termination` / `historical-record` / the period's endDate. */
const separationBlock = z.object({
  type: z.enum(["resignation", "termination"]).optional(),
  reasonCode: z.string().trim().max(64).optional(),
  lastWorkingDate: dateField.optional(),
  reason: z.string().trim().max(500).optional(),
  noticePeriodDays: z.coerce.number().int().min(0).optional(),
});
export type SeparationBlock = z.infer<typeof separationBlock>;

export const hireBody = z.object({
  // Person fields
  firstName: nameField,
  middleName: optionalName,
  lastName: nameField,
  preferredName: optionalName,
  workEmail: emailField,
  phone: phoneField,
  // `identity` field group (03 §9) — writes require `identity:write`
  // (enforced at the service; the fields are simply absent otherwise).
  personalEmail: emailField,
  dateOfBirth: nullableDate,
  // §2.1 link — a User may link at most one Employee.
  userId: nullableRef,
  // Employment (the hire event's record of state)
  employeeNumber: codeField,
  legalEntityId: uuid,
  startDate: dateField,
  endDate: nullableDate,
  jobTitle: optionalName,
  employmentType: z.string().trim().max(64).nullable().optional(),
  employmentBasis: z.string().trim().max(64).nullable().optional(),
  departmentId: nullableRef,
  positionId: nullableRef,
  gradeId: nullableRef,
  costCenterId: nullableRef,
  locationId: nullableRef,
  managerId: nullableRef,
  // Employee-level assignment fields (no Employment column backs them —
  // they are employee-owned, set at hire and via PATCH).
  workScheduleId: nullableRef,
  holidayCalendarId: nullableRef,
  probationEndDate: nullableDate,
  // Historical door — an already-ended first period isn't an error, it
  // needs explicit confirmation (EMPLOYEE_PAST_PERIOD otherwise). The
  // separation intent rides with it; the service supplies defaults.
  confirmHistorical: z.boolean().optional(),
  separation: separationBlock.optional(),
});
export type HireBody = z.infer<typeof hireBody>;

// ── Employment history (POST /employees/:id/employments — §3.2's
//    reconstruction path: an ENDED period + its hire/separation event
//    pair + Termination row; employee status and mirrors untouched) ──

export const historicalEmploymentBody = z.object({
  employeeNumber: codeField,
  legalEntityId: uuid,
  startDate: dateField,
  /** Strictly before today — a period ending today is still active. */
  endDate: dateField,
  jobTitle: optionalName,
  employmentType: z.string().trim().max(64).nullable().optional(),
  employmentBasis: z.string().trim().max(64).nullable().optional(),
  departmentId: nullableRef,
  positionId: nullableRef,
  gradeId: nullableRef,
  costCenterId: nullableRef,
  locationId: nullableRef,
  /** The manager THEN — existence-checked only (may be separated now,
   *  and the historical graph runs no DAG/cycle check). */
  managerId: nullableRef,
  probationEndDate: nullableDate,
  confirmationDate: nullableDate,
  separation: separationBlock.optional(),
});
export type HistoricalEmploymentBody = z.infer<typeof historicalEmploymentBody>;

// ── PATCH — person fields + link + the two employee-level assignment
//    fields + identity-group fields (identity:write-gated at the
//    service). No status, no employment mirrors. ──────────────────────

/** config-engine §4.1 — the custom-field value patch. Keys are the
 *  definition keys; a key present with `null` clears its stored
 *  value. Validation/gating is the studio engine's §4.2 write path. */
const customFieldsPatch = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  z.unknown(),
);

/** `02` §10.1 — the `rowversion` the edit started from. */
const expectedRowversion = z.number().int().positive();

/* line1 is optional on the wire so an update can omit every field
 * the user did NOT touch — the merge semantics are what make concurrent
 * edits to unrelated fields survive (drizzle writes only supplied keys;
 * a stale whole-row body would silently undo a parallel admin's save).
 * The insert path still requires it — enforced in the service, which is
 * the layer that knows whether the row exists. */
export const addressBody = z.object({
  line1: z.string().trim().min(1).max(200).optional(),
  line2: z.string().trim().max(200).nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  state: z.string().trim().max(120).nullable().optional(),
  postalCode: z.string().trim().max(32).nullable().optional(),
  country: z.string().trim().max(120).nullable().optional(),
});
export type AddressBodyInput = z.infer<typeof addressBody>;

export const employeePatchBody = z.object({
  expectedRowversion,
  firstName: nameField.optional(),
  middleName: optionalName,
  lastName: nameField.optional(),
  preferredName: optionalName,
  workEmail: emailField,
  phone: phoneField,
  personalEmail: emailField,
  dateOfBirth: nullableDate,
  userId: nullableRef,
  workScheduleId: nullableRef,
  holidayCalendarId: nullableRef,
  customFields: customFieldsPatch.optional(),
  /** The two addresses the employee's `rowversion` covers — sparse
   *  upserts, saved in the same transaction (`identity:write`). */
  addresses: z
    .object({ home: addressBody.optional(), mailing: addressBody.optional() })
    .optional(),
});
export type EmployeePatchBody = z.infer<typeof employeePatchBody>;

/** §10's ESS self-PATCH (P2-T11 + P4-T6) — the two non-grouped base
 *  fields plus the engine-gated `customFields` patch. `passthrough`
 *  keeps extra keys in the output so the BFF can name them in the
 *  per-field deny (grouped base-field self-writes are Phase-3's
 *  approval-gated PATCH — a stripped-by-zod silent drop would be the
 *  defect this refuses). */
export const selfProfilePatchBody = z
  .object({
    preferredName: optionalName,
    phone: phoneField,
    customFields: customFieldsPatch.optional(),
  })
  .passthrough();
export type SelfProfilePatchBody = z.infer<typeof selfProfilePatchBody>;

// ── Lifecycle events (POST /employees/:id/lifecycle-events — the §3.2
//    write path; `hire` is POST /employees — it creates the row) ──────

const eventBase = {
  effectiveDate: dateField,
  reason: z.string().trim().max(500).optional(),
  /** §3.1 corrections — names the event this row supersedes. */
  correctsEventId: uuid.optional(),
};

const reportReassignments = z
  .array(
    z.object({
      employeeId: uuid,
      toManagerId: uuid.nullable(),
    }),
  )
  .max(500)
  .optional();

export const lifecycleEventBody = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("probation"),
    ...eventBase,
    probationEndDate: dateField,
  }),
  z.object({
    type: z.literal("confirmation"),
    ...eventBase,
    confirmationDate: dateField,
  }),
  z.object({
    type: z.literal("promotion"),
    ...eventBase,
    positionId: nullableRef,
    gradeId: nullableRef,
    jobTitle: optionalName,
    managerId: nullableRef,
    /** §3.2 — MAY also write a CompensationRecord (`reason=promotion`)
     *  in the same tx. `effectiveFrom` is the event's effectiveDate;
     *  the block's `id` is server-managed (the pending-apply path
     *  round-trips the pre-minted ref). Carrying it requires
     *  `compensation:write` on the row — the service gates. */
    compensation: compensationBlock.optional(),
  }),
  z.object({
    type: z.literal("transfer"),
    ...eventBase,
    departmentId: nullableRef,
    locationId: nullableRef,
    /** `employments.legal_entity_id` is NOT NULL — absent or value,
     *  never a clear (unlike the nullable sibling refs). */
    legalEntityId: uuid.optional(),
    managerId: nullableRef,
  }),
  z.object({
    type: z.literal("suspension"),
    ...eventBase,
    /** §3.2 payload `{fromDate, toDate?}` — indefinite allowed. */
    fromDate: dateField.optional(),
    toDate: nullableDate,
  }),
  z.object({
    type: z.literal("reinstatement"),
    ...eventBase,
    suspensionEventId: uuid.optional(),
  }),
  z.object({
    type: z.literal("resignation"),
    ...eventBase,
    noticeDate: dateField.optional(),
    lastWorkingDate: dateField,
    reportReassignments,
  }),
  z.object({
    type: z.literal("termination"),
    ...eventBase,
    reasonCode: codeField,
    /** Defaults to effectiveDate — garden-leave class carries it earlier. */
    lastWorkingDate: dateField.optional(),
    noticePeriodDays: z.number().int().min(0).nullable().optional(),
    reportReassignments,
  }),
  z.object({
    type: z.literal("rehire"),
    ...eventBase,
    // The NEW employment row's fields — new number, new period (§3.2).
    employeeNumber: codeField,
    legalEntityId: uuid,
    startDate: dateField,
    jobTitle: optionalName,
    employmentType: z.string().trim().max(64).nullable().optional(),
    employmentBasis: z.string().trim().max(64).nullable().optional(),
    departmentId: nullableRef,
    positionId: nullableRef,
    gradeId: nullableRef,
    costCenterId: nullableRef,
    locationId: nullableRef,
    managerId: nullableRef,
    probationEndDate: nullableDate,
  }),
]);
export type LifecycleEventBody = z.infer<typeof lifecycleEventBody>;
export type LifecycleEventTypeInput = LifecycleEventBody["type"];

// ── Addresses (the identity-group sub-resource) ─────────────────────

export const addressTypeParam = z.enum(["home", "mailing", "work"]);
export type AddressTypeParam = z.infer<typeof addressTypeParam>;

/** The address sub-resource writes — `expectedRowversion` is the
 *  EMPLOYEE's: an address has no version of its own on the wire. */
export const addressPutBody = addressBody.extend({ expectedRowversion });
export type AddressPutBody = z.infer<typeof addressPutBody>;
export const addressDeleteBody = z.object({ expectedRowversion });
export type AddressDeleteBody = z.infer<typeof addressDeleteBody>;

// ── Parse helper (org.dto.ts convention) ────────────────────────────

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
