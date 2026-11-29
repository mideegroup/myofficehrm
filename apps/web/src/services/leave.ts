import type {
  LeavePolicyDto,
  LeavePolicyEligibility,
  LeaveTypeDto,
  Page,
} from "../types/leave";
import { api } from "./api";

/**
 * The admin leave REST surface (leave.md §10.1) — the `/admin/leave`
 * console's transport. `leave:read` on the list reads, `leave:write`
 * on the mutations, the §10 lifecycle keys on archive/restore —
 * server-side enforcement always; the client only mirrors.
 *
 * Admin POSTs carry no idempotency column server-side (the §10.1
 * recorded posture — code reservation + window-overlap converge
 * retries); the transport still sends its auto `Idempotency-Key`.
 */
export const leaveApi = {
  async listTypes(query?: {
    view?: "list" | "archived" | "purged";
    active?: boolean;
    cursor?: string;
    limit?: number;
  }): Promise<Page<LeaveTypeDto>> {
    const params = new URLSearchParams();
    if (query?.view !== undefined) params.set("view", query.view);
    if (query?.active !== undefined) params.set("active", String(query.active));
    if (query?.cursor !== undefined) params.set("cursor", query.cursor);
    if (query?.limit !== undefined) params.set("limit", String(query.limit));
    const qs = params.size > 0 ? `?${params}` : "";
    const { data } = await api<Page<LeaveTypeDto>>(`/leave/types${qs}`);
    return data;
  },

  async createType(input: {
    code: string;
    name: string;
    paid?: boolean;
    color?: string | null;
    requiresAttachment?: boolean;
    allowHalfDay?: boolean;
    allowNegativeBalance?: boolean;
    unit?: "day" | "hour";
    active?: boolean;
  }): Promise<LeaveTypeDto> {
    const { data } = await api<{ item: LeaveTypeDto }>("/leave/types", {
      method: "POST",
      body: input,
    });
    return data.item;
  },

  /** `code` is immutable after create (§10 — shape-rejected);
   *  `unit` freezes once referenced (the service gates it). */
  async updateType(
    id: string,
    patch: Partial<{
      name: string;
      paid: boolean;
      color: string | null;
      requiresAttachment: boolean;
      allowHalfDay: boolean;
      allowNegativeBalance: boolean;
      unit: "day" | "hour";
      active: boolean;
    }>,
  ): Promise<LeaveTypeDto> {
    const { data } = await api<{ item: LeaveTypeDto }>(`/leave/types/${id}`, {
      method: "PATCH",
      body: patch,
    });
    return data.item;
  },

  async archiveType(id: string): Promise<LeaveTypeDto> {
    const { data } = await api<{ item: LeaveTypeDto }>(
      `/leave/types/${id}/archive`,
      { method: "POST", body: {} },
    );
    return data.item;
  },

  async restoreType(id: string): Promise<LeaveTypeDto> {
    const { data } = await api<{ item: LeaveTypeDto }>(
      `/leave/types/${id}/restore`,
      { method: "POST", body: {} },
    );
    return data.item;
  },

  // ── Policies — §3.1's effective-window chain ─────────────────────

  async listPolicies(query: {
    leaveTypeId: string;
    cursor?: string;
    limit?: number;
  }): Promise<Page<LeavePolicyDto>> {
    const params = new URLSearchParams({ leaveTypeId: query.leaveTypeId });
    if (query.cursor !== undefined) params.set("cursor", query.cursor);
    if (query.limit !== undefined) params.set("limit", String(query.limit));
    const { data } = await api<Page<LeavePolicyDto>>(
      `/leave/policies?${params}`,
    );
    return data;
  },

  /** The succession write — an overlapping open-ended predecessor
   *  auto-closes at `effectiveFrom` inside the same tx. */
  async createPolicy(input: {
    leaveTypeId: string;
    name: string;
    accrualRate?: number;
    accrualFrequency?: "none" | "monthly" | "yearly" | "perPeriod";
    prorationRule?: "none" | "daily" | "completed-months";
    carryoverCap?: number | null;
    carryoverExpiryMonths?: number | null;
    eligibility?: LeavePolicyEligibility | null;
    effectiveFrom: string;
    effectiveTo?: string | null;
  }): Promise<LeavePolicyDto> {
    const { data } = await api<{ item: LeavePolicyDto }>("/leave/policies", {
      method: "POST",
      body: input,
    });
    return data.item;
  },

  /** §3.1 — the window-close ONLY. `effectiveTo: null` clears the
   *  end (future-window reshape); criteria/rate keys are rejected
   *  shape-side (they're a POST supersession). */
  async patchPolicy(
    id: string,
    patch: { effectiveTo?: string | null },
  ): Promise<LeavePolicyDto> {
    const { data } = await api<{ item: LeavePolicyDto }>(
      `/leave/policies/${id}`,
      { method: "PATCH", body: patch },
    );
    return data.item;
  },
};
