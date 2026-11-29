import type {
  ApprovalItem,
  EssLeaveBalanceEntry,
  EssTeamBalanceEntry,
  EssTeamCalendarEntry,
  FileObjectDto,
  LeaveRequestDto,
  LeaveRequestStatusFilter,
  Page,
} from "../types/leave";
import { api } from "./api";

/**
 * The `/bff/v1` leave + approvals + team surface (leave.md §10.2) —
 * the ONLY leave surface ESS pages consume (`00` §3's thin-client
 * posture; the admin REST equivalents live in `./leave.ts` for the
 * admin console).
 *
 * Idempotency (F-LEAVE-3): `create` + `decide` take a caller-pinned
 * key — the component mints one per logical submission (a uuid per
 * form/decision session) so user-driven retries replay instead of
 * double-minting; every other mutating call rides the transport's
 * auto-minted per-call key (`13` §5's convention).
 */
export const essLeaveApi = {
  // ── Balances + my requests ──────────────────────────────────────

  async balances(query?: {
    period?: string;
  }): Promise<{ items: EssLeaveBalanceEntry[] }> {
    const qs = query?.period ? `?period=${query.period}` : "";
    const { data } = await api<{ items: EssLeaveBalanceEntry[] }>(
      `/bff/v1/leave/balances${qs}`,
    );
    return data;
  },

  async listRequests(query?: {
    status?: LeaveRequestStatusFilter;
    period?: string;
    cursor?: string;
    limit?: number;
  }): Promise<Page<LeaveRequestDto>> {
    const params = new URLSearchParams();
    if (query?.status !== undefined) params.set("status", query.status);
    if (query?.period !== undefined) params.set("period", query.period);
    if (query?.cursor !== undefined) params.set("cursor", query.cursor);
    if (query?.limit !== undefined) params.set("limit", String(query.limit));
    const qs = params.size > 0 ? `?${params}` : "";
    const { data } = await api<Page<LeaveRequestDto>>(
      `/bff/v1/leave/requests${qs}`,
    );
    return data;
  },

  /** `status: "draft"` saves a working draft; `"submitted"` (the
   *  server's default) files it for decision in the same call. */
  async createRequest(
    input: {
      leaveTypeId: string;
      startDate: string;
      endDate: string;
      startHalf?: boolean;
      endHalf?: boolean;
      hours?: number;
      reason?: string | null;
      attachmentFileObjectId?: string | null;
      unit?: "day" | "hour";
      status?: "draft" | "submitted";
    },
    idempotencyKey?: string,
  ): Promise<LeaveRequestDto> {
    const { data } = await api<{ item: LeaveRequestDto }>(
      "/bff/v1/leave/requests",
      {
        method: "POST",
        body: input,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      },
    );
    return data.item;
  },

  async getRequest(id: string): Promise<LeaveRequestDto> {
    const { data } = await api<{ item: LeaveRequestDto }>(
      `/bff/v1/leave/requests/${id}`,
    );
    return data.item;
  },

  /** §8.1's owner-editable draft PATCH — create-shape fields only;
   *  `null` clears a nullable field (`hours: null` REQUIRED on an
   *  hour→day type switch). */
  async updateDraft(
    id: string,
    patch: {
      leaveTypeId?: string;
      startDate?: string;
      endDate?: string;
      startHalf?: boolean;
      endHalf?: boolean;
      hours?: number | null;
      reason?: string | null;
      attachmentFileObjectId?: string | null;
      unit?: "day" | "hour";
    },
  ): Promise<LeaveRequestDto> {
    const { data } = await api<{ item: LeaveRequestDto }>(
      `/bff/v1/leave/requests/${id}`,
      { method: "PATCH", body: patch },
    );
    return data.item;
  },

  /** The saved draft's promote transition (§8.1's submit gates). */
  async submitRequest(id: string): Promise<LeaveRequestDto> {
    const { data } = await api<{ item: LeaveRequestDto }>(
      `/bff/v1/leave/requests/${id}/submit`,
      { method: "POST", body: {} },
    );
    return data.item;
  },

  /** Self-cancel → `cancelled` (draft/submitted/approved-per-window). */
  async cancelRequest(id: string, reason?: string): Promise<LeaveRequestDto> {
    const { data } = await api<{ item: LeaveRequestDto }>(
      `/bff/v1/leave/requests/${id}`,
      {
        method: "DELETE",
        body: reason === undefined ? {} : { reason },
      },
    );
    return data.item;
  },

  // ── Attachments (§11) — the ESS-reachable mounts (T9 mounts under
  //    /bff/v1 so the ESS surface stays thin-client; they delegate to
  //    the same LeaveService legs the admin routes expose). ─────────

  /** Stage a file → bare `FileObject` (provenance binds to the
   *  uploader — only the filer may reference it). */
  async uploadAttachment(file: File): Promise<FileObjectDto> {
    const form = new FormData();
    form.append("file", file);
    const { data } = await api<{ item: FileObjectDto }>(
      "/bff/v1/leave/requests/attachments",
      { method: "POST", body: form },
    );
    return data.item;
  },

  /** Signed download for the owner/approver/read-covered axes —
   *  `url` is short-lived; open it immediately. */
  async issueAttachmentDownload(
    requestId: string,
  ): Promise<{ url: string; expiresIn: number }> {
    const { data } = await api<{ item: { url: string; expiresIn: number } }>(
      `/bff/v1/leave/requests/${requestId}/attachment/download`,
      { method: "POST", body: {} },
    );
    return data.item;
  },

  // ── Approvals + team ────────────────────────────────────────────

  /** §7.3's decideable set — assignee ∪ delegate coverage ∪
   *  `leave:approve`-bound (the parked pool included). */
  async listApprovals(): Promise<{ items: ApprovalItem[] }> {
    const { data } = await api<{ items: ApprovalItem[] }>("/bff/v1/approvals");
    return data;
  },

  /** Reject requires `comment` (the core's own 422). */
  async decideApproval(
    taskId: string,
    input: { decision: "approved" | "rejected"; comment?: string },
    idempotencyKey?: string,
  ): Promise<unknown> {
    const { data } = await api<unknown>(
      `/bff/v1/approvals/${taskId}/decision`,
      {
        method: "POST",
        body: input,
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      },
    );
    return data;
  },

  /** Approved day+hour rows on the `team:read` subtree in a window. */
  async teamCalendar(query: {
    from: string;
    to: string;
  }): Promise<{ items: EssTeamCalendarEntry[] }> {
    const { data } = await api<{ items: EssTeamCalendarEntry[] }>(
      `/bff/v1/team/calendar?from=${query.from}&to=${query.to}`,
    );
    return data;
  },

  async teamBalances(query?: {
    period?: string;
  }): Promise<{ items: EssTeamBalanceEntry[] }> {
    const qs = query?.period ? `?period=${query.period}` : "";
    const { data } = await api<{ items: EssTeamBalanceEntry[] }>(
      `/bff/v1/team/balances${qs}`,
    );
    return data;
  },
};
