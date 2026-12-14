import type { AuditEntryInput } from "../audit/audit-writer.js";

/**
 * `DEK_AUDIT` — the audit port for DEK lifecycle events (P2-T14,
 * `14` §6, adr/0007 cond 12). Same seam shape as `TENANT_KEY_STORE`:
 * the port lives in `shared/` so `TenantDekService` stays
 * catalog-blind; the only product implementation is `CatalogDekAudit`
 * in `catalog/crypto` — the platform-executor side no business file
 * can import.
 *
 * What crosses it: `tenant.dek.ensure|shred|rewrap` entries onto the
 * GLOBAL platform chain — the operator-visible ledger `14` §6
 * mandates for key lifecycle (review B4's second half: lifecycle ops
 * wrote no audit row).
 *
 * Specs that wire `InMemoryTenantKeyStore` simply don't bind the
 * token — `TenantDekService` treats an absent binding as the noop
 * (the same posture the in-memory store takes for persistence).
 */
export const DEK_AUDIT = "DEK_AUDIT";

/** The platform chain's actor vocabulary — the principal vocabulary plus
 *  `operator` (adr/0009; catalog `platform_audit_logs.actor_type`). */
export type PlatformAuditActorType =
  "user" | "api_user" | "system_job" | "support" | "operator";

/** Platform-chain input shape without importing the catalog module. */
export type DekAuditEntry = Omit<AuditEntryInput, "actorType"> & {
  actorType: PlatformAuditActorType;
};

export interface DekAudit {
  /** Append one `tenant.dek.*` row — own-tx; failures propagate to
   *  the caller (a failed audit is louder than a missing one). */
  record(entry: DekAuditEntry): Promise<void>;
}

export const NOOP_DEK_AUDIT: DekAudit = {
  record: () => Promise.resolve(),
};
