import type {
  EssCapabilitiesData,
  EssNotificationItem,
} from "@myofficehrm/contracts";

import { api } from "./api";

export interface EssProfileData {
  employee?: { customFields?: Record<string, unknown>; [key: string]: unknown };
  [key: string]: unknown;
}

/**
 * The `/bff/v1` ESS surface (`13` §1) — thin-client reads. The thin
 * controller mounts carry `data` already unwrapped by `api()`.
 *
 * `capabilities` is the session-start negotiation (`13` §3):
 * `modules` is the build's ship-list (a module the build doesn't
 * serve reads `false` — the nav + route gates degrade on it), and
 * `features` is the tenant's resolved `TenantSetting` flag map
 * verbatim — the map nav gating was built to consume (P2-T1's
 * `nav.features` seam lands here).
 */
export const essApi = {
  async form(target: string) {
    const { data } = await api<import("../types/studio").FormDescriptor>(
      `/bff/v1/forms/${target}`,
    );
    return data;
  },

  async profile(): Promise<EssProfileData> {
    const { data } = await api<EssProfileData>("/bff/v1/me/profile");
    return data;
  },

  async patchProfile(body: Record<string, unknown>): Promise<EssProfileData> {
    const { data } = await api<EssProfileData>("/bff/v1/me/profile", {
      method: "PATCH",
      body,
    });
    return data;
  },
  async capabilities(): Promise<EssCapabilitiesData> {
    const { data } = await api<EssCapabilitiesData>("/bff/v1/capabilities");
    return data;
  },

  /** The caller's own feed, newest-first; `?unread=true` filters to
   *  the partial-index read. */
  async listNotifications(query?: {
    unread?: boolean;
    cursor?: string;
    limit?: number;
  }): Promise<{ items: EssNotificationItem[]; nextCursor: string | null }> {
    const params = new URLSearchParams();
    if (query?.unread === true) params.set("unread", "true");
    if (query?.cursor !== undefined) params.set("cursor", query.cursor);
    if (query?.limit !== undefined) params.set("limit", String(query.limit));
    const qs = params.size > 0 ? `?${params}` : "";
    const { data } = await api<{
      items: EssNotificationItem[];
      nextCursor: string | null;
    }>(`/bff/v1/notifications${qs}`);
    return data;
  },

  /** Own + unread → `readAt = now()`; already-read answers unchanged. */
  async markNotificationRead(id: string): Promise<EssNotificationItem> {
    const { data } = await api<{ item: EssNotificationItem }>(
      `/bff/v1/notifications/${id}/read`,
      { method: "POST", body: {} },
    );
    return data.item;
  },
};

/** Fired by the notifications surface after read-state writes — the
 *  shell's unread-count hook re-reads on it (no polling). */
export const NOTIFICATIONS_CHANGED_EVENT = "moh:notifications-changed";

export function emitNotificationsChanged(): void {
  window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED_EVENT));
}
