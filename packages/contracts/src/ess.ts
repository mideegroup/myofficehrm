import type { AuthUserView } from "./auth.js";

/**
 * ESS (employee self-service) wire shapes — spec `13` §1's BFF
 * surface mounted at `/bff/v1/`, the Phase-2 subset (P2-T11,
 * employee-core §10). `13` is versioned like the sdk: breaking
 * changes are majors, so `ESS_CONTRACT_VERSION` rides the wire for
 * clients to pin on.
 *
 * `/bff/v1/` is the FIRST-PARTY `13` namespace only — third-party/
 * public-API consumers get their own surface + machine-principal auth
 * when that card lands (recorded under backlog D-P2-2/P2-T11); these
 * shapes are never widened for them.
 */

/** The contract version `GET /bff/v1/capabilities` reports (§3). */
export const ESS_CONTRACT_VERSION = 1;

/** Header carrying §5's mutation idempotency credential. */
export const IDEMPOTENCY_KEY_HEADER = "Idempotency-Key";

/**
 * §3's capability map — the client feature-degrade input. A module
 * key reads `true` only when THIS build serves its routes; unshipped
 * surface reads `false` (never removed — the key set is the contract
 * vocabulary — and never `true` prematurely: lying is a defect).
 */
export interface EssModules {
  me: boolean;
  profile: boolean;
  documents: boolean;
  directory: boolean;
  team: boolean;
  leave: boolean;
  attendance: boolean;
  schedule: boolean;
  approvals: boolean;
  payslips: boolean;
  notifications: boolean;
  /** D-P2-2 — `true` only when an `midee-ai` package registers. */
  ask: boolean;
}

/** `GET /bff/v1/capabilities` — the session-start negotiation (§3). */
export interface EssCapabilitiesData {
  contractVersion: number;
  modules: EssModules;
  /** The tenant's resolved entitlement flags verbatim — `module:<n>`/
   *  `cap:<n>` from the cached snapshot (02 §6, adr/0005). */
  features: Record<string, boolean>;
  limits: {
    documentUploadMaxBytes: number;
    downloadTokenTtlSeconds: number;
    listPageSizeMax: number;
  };
  /** Sunset notices for contract endpoints (empty when none). */
  deprecations: string[];
}

/** The tenant block `GET /bff/v1/me` returns. */
export interface EssTenantInfo {
  id: string;
  slug?: string;
  name?: string;
}

/**
 * `GET /bff/v1/me` — employee-core §2.1's link chain materialized:
 * the authenticated identity, the linked employee (the same DTO
 * `GET /me/profile` returns — domain-owned shape, projected per
 * caller), and the tenant context. `employee` is `null` for an
 * unlinked user — "an unlinked employee simply has no ESS surface"
 * is a clean response, never an error.
 */
export interface EssMeData {
  user: AuthUserView;
  employee: Record<string, unknown> | null;
  tenant: EssTenantInfo;
}

/**
 * `GET /bff/v1/directory` + `GET /bff/v1/team` entries — §8.3's
 * org-surface `read` cell ("directory subset"): base profile fields
 * only, NEVER grouped data. The allowlist is deliberately narrow —
 * a missing field is a feature request, a leaked field is an
 * incident. Org refs resolve to `{id, name|title}` so clients never
 * follow-up-fetch display names.
 */
export interface EssDirectoryEntry {
  id: string;
  employeeNumber: string | null;
  firstName: string;
  preferredName: string | null;
  lastName: string;
  workEmail: string | null;
  status: string;
  /** The active employment's title — `null` outside an active stint. */
  jobTitle: string | null;
  department: { id: string; name: string } | null;
  position: { id: string; title: string } | null;
  location: { id: string; name: string } | null;
  managerId: string | null;
}

/**
 * `GET /bff/v1/notifications` items + `POST …/{id}/read` responses
 * (P3-T8 — `03` §8 + leave.md §12.2). The row's projection verbatim:
 * `type` is the outbox event type, `payload` carries the RENDERED copy
 * (stored at derivation — a template edit doesn't rewrite delivered
 * rows) plus flat event refs and the derivation's `outboxEventId`
 * correlation key.
 */
export interface EssNotificationPayload {
  /** The template's `subject` line rendered for `inapp` (the §8
   *  column's reuse as the in-app headline — recorded ruling). */
  title: string;
  body: string;
  /** `requestId`/`documentId`/… event refs + `outboxEventId`. */
  [ref: string]: unknown;
}

export interface EssNotificationItem {
  id: string;
  type: string;
  channel: string;
  payload: EssNotificationPayload;
  readAt: string | null;
  createdAt: string;
}
