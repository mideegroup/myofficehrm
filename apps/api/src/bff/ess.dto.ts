import type { Request } from "express";
import { z } from "zod";

import { validationFailed } from "../shared/auth/errors.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import {
  DOCUMENT_TYPE_KEYS,
  type DocumentType,
} from "../shared/documents/document.repository.js";
import {
  businessDate,
  LEAVE_REQUEST_STATUSES,
} from "../hrm/leave/leave.dto.js";

/**
 * ESS `/bff/v1/` request DTOs (P2-T11 — spec `13` §1/§5, employee-core
 * §10) — zod at the controller edge, same conventions as the domain
 * DTO files. The BFF owns ONLY wire-shape work: parsing, the upload
 * field set, and §5's per-field validation envelope — every read/
 * write delegates to the domain services.
 *
 * What's deliberately NOT in any body: `sensitive` (a self upload can
 * never write a row the §8.3 self column withholds), `view`/`status`
 * filters (the ESS list surfaces ship the live view only), and any
 * grouped profile field (Phase-3's approval-gated PATCH).
 */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());
export const uuidParam = uuid;

const dateField = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "expected ISO-8601 YYYY-MM-DD")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
  }, "not a valid calendar date");
const nullableDate = dateField.nullable().optional();

const documentTypeField = z.enum(
  DOCUMENT_TYPE_KEYS as [DocumentType, ...DocumentType[]],
);

/** Multipart upload fields — the self half of `uploadFields`: no
 *  `sensitive` (always non-sensitive) — §5.2's `employeeSubmittable`
 *  gate runs at the service. */
export const essUploadFields = z.object({
  documentType: documentTypeField,
  issuingCountry: z.string().trim().max(120).optional(),
  expiryDate: nullableDate,
});
export type EssUploadFields = z.infer<typeof essUploadFields>;

/** `GET /bff/v1/documents` — cursor pagination only; the list is the
 *  caller's own LIVE non-sensitive set (no `view`/`status` knobs —
 *  §10's visibility views aren't an ESS surface). */
export const essDocumentQuery = z.object({
  cursor: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  documentType: documentTypeField.optional(),
});
export type EssDocumentQuery = z.infer<typeof essDocumentQuery>;

/** `GET /bff/v1/directory` + `GET /bff/v1/team` — §5's cursor page. */
export const pageQuery = z.object({
  cursor: uuid.optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
export type PageQuery = z.infer<typeof pageQuery>;

// ── P3-T7 — the leave + approvals rows (leave.md §10.2 verbatim) ────

/** `GET /bff/v1/leave/balances` — `?period=` optional (a leave-year
 *  START date); default = the caller's current period. */
export const essLeaveBalancesQuery = z.object({
  period: businessDate.optional(),
});
export type EssLeaveBalancesQuery = z.infer<typeof essLeaveBalancesQuery>;

/** `GET /bff/v1/leave/requests` — own rows only (`employeeId` binds
 *  server-side; a client-supplied one is stripped like every other
 *  unlisted query key — ignored, never honored). `?status=`/
 *  `?period=` + the §5 cursor page. */
export const essLeaveRequestsQuery = z.object({
  /** The requests page's `nextCursor` is the service's composite
   *  ledger cursor (`epoch~uuid`), not a bare uuid — the string passes
   *  through and `decodeLedgerCursor` rejects a malformed one. */
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  status: z.enum(LEAVE_REQUEST_STATUSES).optional(),
  period: businessDate.optional(),
});
export type EssLeaveRequestsQuery = z.infer<typeof essLeaveRequestsQuery>;

/** `POST /bff/v1/leave/requests` — the create shape + `status`
 *  (`draft`|`submitted`, default `submitted` → the service's
 *  direct-submit leg). `employeeId` is NOT a field — the self axis
 *  binds server-side. */
export const essLeaveRequestBody = z
  .object({
    leaveTypeId: uuid,
    startDate: businessDate,
    endDate: businessDate,
    startHalf: z.boolean().optional(),
    endHalf: z.boolean().optional(),
    hours: z.number().positive().max(24).multipleOf(0.01).optional(),
    reason: z.string().trim().max(2000).nullish(),
    attachmentFileObjectId: uuid.nullish(),
    unit: z.enum(["day", "hour"]).optional(),
    status: z.enum(["draft", "submitted"]).optional(),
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
export type EssLeaveRequestBody = z.infer<typeof essLeaveRequestBody>;

/** `DELETE /bff/v1/leave/requests/{id}` — an optional body may carry
 *  a reason (self-cancel doesn't require one; the column posture is
 *  the service's). */
export const essLeaveCancelBody = z.object({
  reason: z.string().trim().max(500).nullish(),
});
export type EssLeaveCancelBody = z.infer<typeof essLeaveCancelBody>;

/** `POST /bff/v1/approvals/{id}/decision` — §7.3's decision shape
 *  verbatim (reject-without-comment is the core's own 422). */
export const essLeaveDecisionBody = z.object({
  decision: z.enum(["approved", "rejected"]),
  comment: z.string().trim().max(2000).nullish(),
});
export type EssLeaveDecisionBody = z.infer<typeof essLeaveDecisionBody>;

/** `GET /bff/v1/team/calendar` — `?from&to` optional (default = the
 *  caller's current leave-year window); the pair is shape-checked
 *  together at the service. */
export const essTeamCalendarQuery = z.object({
  from: businessDate.optional(),
  to: businessDate.optional(),
});
export type EssTeamCalendarQuery = z.infer<typeof essTeamCalendarQuery>;

/** `GET /bff/v1/team/balances` — `?period=` optional like the self
 *  balances read. */
export const essTeamBalancesQuery = z.object({
  period: businessDate.optional(),
});
export type EssTeamBalancesQuery = z.infer<typeof essTeamBalancesQuery>;

// ── P3-T8 — the notifications rows (`13` §1) ────────────────────────

/** `GET /bff/v1/notifications` — own rows only (`userId` binds
 *  server-side); `?unread=true` + the §5 cursor page (the service's
 *  `epoch~uuid` composite — a malformed one is the service's 422). */
export const essNotificationsQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  unread: z.enum(["true", "false"]).optional(),
});
export type EssNotificationsQuery = z.infer<typeof essNotificationsQuery>;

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

/** The request-metadata half of §5 — ip/user-agent/requestId resolved
 *  identically on every route; hoisted here so the two controllers
 *  share one definition. */
export function requestMeta(request: Request & RequestWithId) {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId: resolveRequestId(request),
  };
}
