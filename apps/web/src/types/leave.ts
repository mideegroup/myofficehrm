/**
 * Leave domain wire shapes (P3-T9) — mirror the api DTOs in
 * `apps/api/src/hrm/leave/leave.service.ts` (`LeaveTypeDto`,
 * `LeavePolicyDto`, `LeaveRequestDto`, the §10.2 ESS rows) and the
 * approvals inbox projection (`ess-leave.controller.ts`). The
 * `tenancy.ts` convention applies: a shape that is not a
 * `packages/contracts` canon shape is defined next to its consumer.
 *
 * Business dates travel as `YYYY-MM-DD` strings — render them through
 * `i18n`'s `formatBizDate`, never ad-hoc `Date` formatting.
 */

/** Keyset page — `nextCursor` is the service's composite cursor. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type LeaveUnit = "day" | "hour" | string;

// ── Admin REST (`/leave/*`) ──────────────────────────────────────────

export interface LeaveTypeDto {
  id: string;
  code: string;
  name: string;
  paid: boolean;
  /** `#RRGGBB`, null = no swatch. */
  color: string | null;
  requiresAttachment: boolean;
  allowHalfDay: boolean;
  allowNegativeBalance: boolean;
  unit: LeaveUnit;
  active: boolean;
  createdBy: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** §3.3's eligibility grammar — passed through verbatim on read. */
export interface LeavePolicyEligibility {
  legalEntityIds?: string[] | undefined;
  minTenureDays?: number | undefined;
  employmentTypes?: string[] | undefined;
}

export interface LeavePolicyDto {
  id: string;
  leaveTypeId: string;
  name: string;
  accrualRate: number | null;
  accrualFrequency: string;
  prorationRule: string;
  carryoverCap: number | null;
  carryoverExpiryMonths: number | null;
  eligibility: LeavePolicyEligibility | null;
  /** `[from, to)` — `effectiveTo` null = open-ended (the live edge). */
  effectiveFrom: string;
  effectiveTo: string | null;
  createdBy: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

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

export interface LegalEntityDto {
  id: string;
  name: string;
  code: string;
  active: boolean;
}

/** `POST …/attachments` mint — the bare FileObject descriptor. */
export interface FileObjectDto {
  id: string;
  originalName: string;
  mimeDetected: string | null;
  sizeBytes: number;
  /** The `07` §5 pipeline state — `scanning`/`clean`/`quarantined`. */
  status: string;
  createdAt: string;
}

// ── ESS (`/bff/v1/*`) ───────────────────────────────────────────────

/** `GET /bff/v1/leave/balances` entry — the type block IS the request
 *  form's descriptor (`unit`/`allowHalfDay`/`requiresAttachment`
 *  drive which fields exist; leave.md §10.2). */
export interface EssLeaveTypeDescriptor {
  id: string;
  code: string;
  name: string;
  color: string | null;
  unit: LeaveUnit;
  requiresAttachment: boolean;
  allowHalfDay: boolean;
}

export interface EssLeaveBalanceEntry {
  type: EssLeaveTypeDescriptor;
  period: string;
  entitled: number;
  adjusted: number;
  taken: number;
  pending: number;
  available: number;
}

export type LeaveRequestStatus =
  "draft" | "submitted" | "approved" | "rejected" | "cancelled" | string;

export interface LeaveRequestDto {
  id: string;
  employeeId: string;
  leaveTypeId: string;
  startDate: string;
  endDate: string;
  startHalf: boolean | null;
  endHalf: boolean | null;
  unit: LeaveUnit;
  hours: number | null;
  /** F-LEAVE-2 — frozen at submit; null while draft. */
  amount: number | null;
  reason: string | null;
  status: LeaveRequestStatus;
  period: string | null;
  attachmentFileObjectId: string | null;
  workflowInstanceId: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  /** Detail adds — the bound pending task + the file descriptor. */
  task?:
    | { id: string; status: string; assigneeEmployeeId: string | null }
    | undefined;
  attachment?:
    { fileObjectId: string; status: string; originalName: string } | undefined;
}

export const LEAVE_REQUEST_STATUSES = [
  "draft",
  "submitted",
  "approved",
  "rejected",
  "cancelled",
] as const;

export type LeaveRequestStatusFilter = (typeof LEAVE_REQUEST_STATUSES)[number];

/** `GET /bff/v1/approvals` row — task + the registry-resolved subject
 *  (leave.md §7.1's `resolveSubjectSummary` projection). */
export interface ApprovalTaskDto {
  id: string;
  workflowInstanceId: string;
  sequence: number;
  kind: string;
  /** null = the parked pool (decideable under the `leave:approve` bound). */
  assigneeEmployeeId: string | null;
  status: string;
  decidedBy: string | null;
  decidedAt: string | null;
  comment: string | null;
  createdAt: string;
}

export interface LeaveRequestSubject {
  id: string;
  employee: { id: string; name: string | null };
  leaveType: { code: string | null; name: string | null; color: string | null };
  startDate: string;
  endDate: string;
  unit: LeaveUnit;
  amount: number | null;
  reason: string | null;
  /** `clean`/`scanning`/`quarantined`; null when no ref is bound. */
  attachmentStatus: string | null;
}

export interface ApprovalItem {
  task: ApprovalTaskDto;
  subjectType: string;
  subject: LeaveRequestSubject | Record<string, unknown>;
}

export interface EssTeamCalendarEntry {
  employeeId: string;
  name: string | null;
  dates: string[];
  leaveType: { code: string | null; name: string | null; color: string | null };
  unit: LeaveUnit;
}

export interface EssTeamBalanceEntry extends EssLeaveBalanceEntry {
  employeeId: string;
  name: string | null;
}
