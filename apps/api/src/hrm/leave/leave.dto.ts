import { z } from "zod";

import { validationFailed } from "../../shared/auth/errors.js";

/**
 * Leave admin request DTOs (P3-T2 — leave.md §2/§3/§10.1 + spec `02`
 * §10 + `13` §5) — zod at the controller edge, same convention as
 * `org.dto.ts`.
 *
 * `undefined` = field absent (leave unchanged on PATCH); explicit
 * `null` = clear/nullable write. The `code_normalized` unique lives in
 * the schema (generated column) — bodies carry the verbatim `code`;
 * the DB binds the normal form.
 */
// UUIDs canonicalize to lowercase — PostgreSQL resolves every spelling
// to the same value (the org.dto.ts comment's string-compare rationale
// applies to the composite policy cursor too).
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
const codeField = z.string().trim().min(1).max(64);
const nameField = z.string().trim().min(1).max(200);

// A REAL calendar date — `z.iso.date()` validates the calendar
// (format-only regexes let 02-29 non-leap through to a driver-level
// 500); the year-0 guard is the holidayCreateBody convention. The
// upper cap keeps the service's `9999-12-31` open-ended sentinel
// strictly above every LEGAL bound — a literal sentinel on the wire
// would collide with the +∞ substitution in window math.
export const businessDate = z.iso
  .date()
  .refine(
    (value) => !value.startsWith("0000-"),
    "Year must be greater than zero",
  )
  .refine(
    (value) => value < "9999-12-31",
    "9999-12-31 is the open-ended sentinel, not a business date",
  );

export const uuidParam = uuid;

// ── List queries ────────────────────────────────────────────────────

export const listTypesQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  active: z.enum(["true", "false"]).optional(),
  /** §10's lifecycle view — absent = the live List view. */
  view: z.enum(["list", "archived", "purged"]).optional(),
});
export type ListTypesQuery = z.infer<typeof listTypesQuery>;

export const listPoliciesQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  leaveTypeId: uuid.optional(),
  view: z.enum(["list", "archived", "purged"]).optional(),
});
export type ListPoliciesQuery = z.infer<typeof listPoliciesQuery>;

/** §10: purge carries a REASON — audit payload, never a column. The
 *  field must be PRESENT (blank passes through to the domain rule —
 *  LEAVE_PURGE_REASON_REQUIRED, not a shape rejection). */
export const purgeBody = z.object({
  reason: z.string().trim().max(500),
});
export type PurgeBody = z.infer<typeof purgeBody>;

// ── LeaveType (§2) ──────────────────────────────────────────────────

export const leaveTypeCreateBody = z.object({
  code: codeField,
  name: nameField,
  paid: z.boolean().optional(),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "color must be a #RRGGBB hex value")
    .nullish(),
  requiresAttachment: z.boolean().optional(),
  allowHalfDay: z.boolean().optional(),
  allowNegativeBalance: z.boolean().optional(),
  /** §2.2 — settable at create; frozen once referenced (the service's
   *  frozen-axes check, not a shape rule). */
  unit: z.enum(["day", "hour"]).optional(),
  active: z.boolean().optional(),
});
export type LeaveTypeCreateInput = z.infer<typeof leaveTypeCreateBody>;

/** §10 — `code` is reserved FOREVER: immutable after create (archived/
 *  purged rows still own it). Named here at the shape boundary so a
 *  code-carrying PATCH is a 422 naming §10, not a silent strip — the
 *  same "no silent drop" posture `employeePatchBody`'s passthrough
 *  takes. `unit` stays shape-legal: its freeze is reference-gated,
 *  which only the service can see. */
export const leaveTypePatchBody = leaveTypeCreateBody
  .partial()
  .superRefine((data, ctx) => {
    if (data.code !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["code"],
        message:
          "code is reserved forever — immutable after create (leave.md §2/§10)",
      });
    }
  });
export type LeaveTypePatchInput = z.infer<typeof leaveTypePatchBody>;

// ── LeavePolicy (§3) ────────────────────────────────────────────────

/** §3.3's eligibility grammar — exactly three named keys,
 *  optional-or-closed. `strictObject` turns an unknown key into a
 *  per-field VALIDATION_FAILED (a stripped typo like `legalEntityId`
 *  would silently change who is eligible — the defect this refuses).
 *  Empty/absent = everyone eligible (legal). `legalEntityIds`
 *  resolution to live rows is the service's §2.1 reference check —
 *  the shape can't see tenant data. */
export const eligibilityBody = z
  .strictObject({
    legalEntityIds: z.array(uuid).max(500).optional(),
    minTenureDays: z.number().int().min(0).max(36500).optional(),
    employmentTypes: z
      .array(z.string().trim().min(1).max(64))
      .max(64)
      .optional(),
  })
  .nullish();
export type EligibilityBody = z.infer<typeof eligibilityBody>;

// numeric(10,2) on the wire is a JSON number; `multipleOf(0.01)`
// rejects >2dp up front rather than letting the column silently round.
const rateField = z
  .number()
  .positive()
  .max(99999999.99)
  .multipleOf(0.01)
  .optional();
const capField = z
  .number()
  .positive()
  .max(99999999.99)
  .multipleOf(0.01)
  .nullish();

export const LEAVE_ACCRUAL_FREQUENCIES = [
  "none",
  "monthly",
  "yearly",
  "perPeriod",
] as const;
export const LEAVE_PRORATION_RULES = [
  "none",
  "daily",
  "completed-months",
] as const;

export const leavePolicyCreateBody = z
  .object({
    leaveTypeId: uuid,
    name: nameField,
    /** The schema CHECK's biconditional as a shape rule: rate IS NULL
     *  ⟺ frequency 'none' — enforced here so a mismatch is a clean
     *  422, never a driver-level 500. */
    accrualRate: rateField,
    accrualFrequency: z.enum(LEAVE_ACCRUAL_FREQUENCIES).optional(),
    prorationRule: z.enum(LEAVE_PRORATION_RULES).optional(),
    /** NULL = ZERO carryover (§3.4's explicit default) — `null` and
     *  absent both mean it; a positive number caps the carry. */
    carryoverCap: capField,
    /** NULL = the carry doesn't expire inside the period. */
    carryoverExpiryMonths: z.number().int().min(1).max(1200).nullish(),
    eligibility: eligibilityBody,
    /** `[effective_from, effective_to)` — half-open like every other
     *  versioned window (compensation_records precedent); NULL to =
     *  open-ended = the current policy. */
    effectiveFrom: businessDate,
    effectiveTo: businessDate.nullish(),
  })
  .superRefine((data, ctx) => {
    const frequency = data.accrualFrequency ?? "none";
    const hasRate = data.accrualRate !== undefined;
    if (frequency === "none" && hasRate) {
      ctx.addIssue({
        code: "custom",
        path: ["accrualRate"],
        message:
          "accrualRate must be absent when accrualFrequency is 'none' (the schema CHECK's biconditional)",
      });
    }
    if (frequency !== "none" && !hasRate) {
      ctx.addIssue({
        code: "custom",
        path: ["accrualRate"],
        message: `accrualRate is required when accrualFrequency is '${frequency}'`,
      });
    }
    if (
      data.effectiveTo !== undefined &&
      data.effectiveTo !== null &&
      data.effectiveTo <= data.effectiveFrom
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["effectiveTo"],
        message: "effectiveTo must be after effectiveFrom",
      });
    }
  });
export type LeavePolicyCreateInput = z.infer<typeof leavePolicyCreateBody>;

/**
 * §3.1/§10.1 — PATCH is the window-close ONLY. `looseObject` keeps
 * foreign keys in the output so the service can name them in the
 * §3.1 VALIDATION_FAILED (the employee-PATCH passthrough posture: a
 * silently-stripped `accrualRate` would LOOK like a successful edit
 * while changing nothing — the exact bug this card exists to prevent).
 * The `UPDATE(effective_to)` column grant is the physical boundary:
 * criteria/rate fields are not writable by app_runtime at all, on ANY
 * window class.
 */
export const leavePolicyPatchBody = z.looseObject({
  /** Explicit `null` clears the end — legal ONLY on a FUTURE window
   *  (§3.1's reshape; the service classifies). Absent = no-op. */
  effectiveTo: businessDate.nullish(),
});
export type LeavePolicyPatchInput = z.infer<typeof leavePolicyPatchBody>;

// ── P3-T3 ledger surfaces (§4.1/§6/§10.1) ───────────────────────────

/** `GET /leave/entitlements` — employeeId is the required
 *  scope-intersect anchor (§9.2's read axes); period + type filter. */
export const listEntitlementsQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  employeeId: uuid,
  period: businessDate.optional(),
  leaveTypeId: uuid.optional(),
});
export type ListEntitlementsQuery = z.infer<typeof listEntitlementsQuery>;

export const listBalancesQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  employeeId: uuid,
  period: businessDate.optional(),
});
export type ListBalancesQuery = z.infer<typeof listBalancesQuery>;

export const listAdjustmentsQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  employeeId: uuid,
  period: businessDate.optional(),
});
export type ListAdjustmentsQuery = z.infer<typeof listAdjustmentsQuery>;

// numeric(10,2) wire shape — >2dp rejected at the shape edge, never
// silently rounded by the column.
const ledgerAmountField = z
  .number()
  .min(-99999999.99)
  .max(99999999.99)
  .multipleOf(0.01);

/** `POST /leave/entitlements` — the manual grant. `period` is the
 *  leave-year START (its alignment under `leave.yearStart` is the
 *  service's §4.1 check, not a shape rule); `carriedOver` names the
 *  carry-in residue inside `amount` (§4.6's Σ source). */
export const postEntitlementBody = z
  .object({
    employeeId: uuid,
    leaveTypeId: uuid,
    period: businessDate,
    /** §6.1's CHECK — `> 0`; the quantum is the type's, a service
     *  concern. */
    amount: z.number().positive().max(99999999.99).multipleOf(0.01),
    carriedOver: z.number().min(0).max(99999999.99).multipleOf(0.01).nullish(),
    /** NULL = manual post; a live policy OF THE SAME TYPE when present
     *  (the service's reference check). */
    sourcePolicyId: uuid.nullish(),
  })
  .superRefine((data, ctx) => {
    if (
      data.carriedOver !== undefined &&
      data.carriedOver !== null &&
      data.carriedOver > data.amount
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["carriedOver"],
        message: "carriedOver must be within [0, amount] (the §6.1 CHECK)",
      });
    }
  });
export type PostEntitlementInput = z.infer<typeof postEntitlementBody>;

/** `POST /leave/adjustments` — the correction ledger's admin row.
 *  `reason` is the admin vocabulary `manual | correction` —
 *  `carryover-expiry` is the sweep's reserved word, never a user post.
 *  `actorId` is NOT a body field: the posting user's id binds
 *  server-side (NULL is for system sweeps only). */
export const postAdjustmentBody = z.object({
  employeeId: uuid,
  leaveTypeId: uuid,
  period: businessDate,
  /** §6.1's CHECK — signed, non-zero. */
  amount: ledgerAmountField.refine(
    (value) => value !== 0,
    "amount must be non-zero",
  ),
  reason: z.enum(["manual", "correction"]),
});
export type PostAdjustmentInput = z.infer<typeof postAdjustmentBody>;

// ── P3-T5 — the LeaveRequest write paths (§5.1/§8.1/§10.1) ─────────

export const LEAVE_REQUEST_STATUSES = [
  "draft",
  "submitted",
  "approved",
  "rejected",
  "cancelled",
] as const;

/** `GET /leave/requests?employeeId&status&period` — §10.1's filters;
 *  `employeeId` is the required scope-intersect anchor (the ledger
 *  reads' posture). `period` is a leave-year START date — its
 *  `startDate`-derived window is the service's §5.4 filter. */
export const listRequestsQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  employeeId: uuid,
  status: z.enum(LEAVE_REQUEST_STATUSES).optional(),
  period: businessDate.optional(),
});
export type ListRequestsQuery = z.infer<typeof listRequestsQuery>;

/** `POST /leave/requests` — create a draft OR direct-submit
 *  (`submit: true`). The unit-driven shape (hours vs halves,
 *  single-date hour) is the TYPE's `unit` — shape rules live in the
 *  service where the type resolves; this shape only enforces what a
 *  request can never carry (a backwards range, a `unit` string that
 *  isn't a unit — `unit` itself is advisory: mismatch with the type
 *  → LEAVE_UNIT_MISMATCH, the §10.2 fallback posture). */
export const createRequestBody = z
  .object({
    /** The filed-for employee — absent = the actor's linked employee
     *  (the self axis); a foreign id requires `leave:write` coverage. */
    employeeId: uuid.optional(),
    leaveTypeId: uuid,
    startDate: businessDate,
    endDate: businessDate,
    startHalf: z.boolean().optional(),
    endHalf: z.boolean().optional(),
    /** Hour-unit charge — 0.25 granularity is the type's quantum rule;
     *  `≤ scheduledHours(date)` is the service's §5.1 cap. */
    hours: z.number().positive().max(24).multipleOf(0.01).optional(),
    /** Non-empty at SUBMIT (the column posture: drafts may carry
     *  NULL); whitespace-only is the service's reason gate. */
    reason: z.string().trim().max(2000).nullish(),
    /** §11 — ref-not-serve; existence-validated at write. */
    attachmentFileObjectId: uuid.nullish(),
    /** §5.1 — advisory; the type's unit governs. */
    unit: z.enum(["day", "hour"]).optional(),
    /** `true` = create-submit in one call (§8.1's "direct submit"). */
    submit: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.endDate < data.startDate) {
      ctx.addIssue({
        code: "custom",
        path: ["endDate"],
        message: "endDate must be on or after startDate",
      });
    }
  });
export type CreateRequestInput = z.infer<typeof createRequestBody>;

/** §8.1's owner-editable draft edit — the ESS `PATCH …/{id}` (the
 *  deferred draft PATCH P3-T5 recorded for T7). Editable = the
 *  create-shape fields only: `employeeId`/`submit`/`status` are NOT
 *  patchable (the owner binds server-side; submit stays a transition;
 *  `amount` never carries — F-LEAVE-2's freeze belongs to the submit
 *  leg). All fields optional; absent = keep the stored value,
 *  explicit `null` clears where the column is nullable. */
export const updateDraftRequestBody = z
  .object({
    leaveTypeId: uuid.optional(),
    startDate: businessDate.optional(),
    endDate: businessDate.optional(),
    startHalf: z.boolean().optional(),
    endHalf: z.boolean().optional(),
    /** `null` is the explicit clear — the hour→day type switch can't
     *  validate while a stored `hours` rides the merge, so the column
     *  being nullable means the PATCH must carry the clear. An hourly
     *  type still rejects the cleared shape at the merge check. */
    hours: z.number().positive().max(24).multipleOf(0.01).nullish(),
    reason: z.string().trim().max(2000).nullish(),
    attachmentFileObjectId: uuid.nullish(),
    /** Advisory like create — mismatch with the RESOLVED type's unit
     *  is the service's `LEAVE_UNIT_MISMATCH`. */
    unit: z.enum(["day", "hour"]).optional(),
  })
  .superRefine((data, ctx) => {
    if (
      data.startDate !== undefined &&
      data.endDate !== undefined &&
      data.endDate < data.startDate
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["endDate"],
        message: "endDate must be on or after startDate",
      });
    }
  });
export type UpdateDraftRequestInput = z.infer<typeof updateDraftRequestBody>;

/** `POST /leave/requests/:id/cancel` — §8.1: `reason` is REQUIRED on
 *  an admin cancel (a `leave:write` filer cancelling another's row);
 *  optional on self-cancel. Presence alone passes — the service names
 *  the requirement. */
export const cancelRequestBody = z.object({
  reason: z.string().trim().max(500).nullish(),
});
export type CancelRequestInput = z.infer<typeof cancelRequestBody>;

/** `POST /leave/requests/:id/decision` — §7.3's three authorization
 *  paths live in the core; this shape carries the decision + comment
 *  (reject-without-comment is the core's own 422). */
export const decisionBody = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().trim().max(2000).nullish(),
});
export type DecisionInput = z.infer<typeof decisionBody>;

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
