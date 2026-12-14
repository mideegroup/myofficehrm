import { randomUUID } from "node:crypto";

import {
  acquirePlatformAuditLock,
  canonicalPlatformInet,
  insertPlatformAuditLog,
  selectPlatformAuditHead,
  type PlatformAuditActorType,
  type PlatformAuditLogRow,
  type PlatformTx,
} from "@myofficehrm/db-catalog";

import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";

/** The catalog chain's actor vocabulary is the principal vocabulary plus
 *  `operator` (adr/0009) — `user` is an Account acting on itself,
 *  `system_job` a system write (actor id NULL). */
export type PlatformAuditEntryInput = Omit<AuditEntryInput, "actorType"> & {
  actorType: PlatformAuditActorType;
};
import {
  computeAuditHash,
  normalizeOptionalUuid,
  normalizeUuid,
  toIsoMs,
  type AuditEnvelope,
} from "../../shared/audit/canonical.js";
import { redactAuditValues } from "../../shared/audit/redact.js";

/**
 * The platform chain's append core — extracted from
 * `PlatformAuditWriter.append` (P2-T14) so catalog-side producers that
 * cannot inject the writer itself still mint honest chained rows:
 * `CryptoModule`'s `CatalogDekAudit` is the first consumer (the writer
 * needs `AuditWriter` — a business-graph dependency `CryptoModule`
 * cannot reach without a module cycle).
 *
 * The protocol is identical to the writer's: chain-head lock → seq+1
 * → prevHash bind → canonical hash → insert; the `UNIQUE (seq)` index
 * stays the fork backstop.
 */
export async function appendPlatformAuditEntry(
  tx: PlatformTx,
  input: PlatformAuditEntryInput,
): Promise<PlatformAuditLogRow> {
  await acquirePlatformAuditLock(tx);
  const head = await selectPlatformAuditHead(tx);
  const seq = (head?.seq ?? 0) + 1;
  const id = randomUUID();
  const timestamp = input.timestamp ?? new Date();
  const ip =
    input.ip === undefined ? null : await canonicalPlatformInet(tx, input.ip);
  const envelope: AuditEnvelope = {
    v: 1,
    chain: "catalog.platform_audit_logs",
    id: normalizeUuid(id, "id"),
    tenantId: null,
    seq,
    actorId: normalizeOptionalUuid(input.actorId, "actorId"),
    actorType: input.actorType,
    action: input.action,
    entityType: input.entityType ?? null,
    entityId: normalizeOptionalUuid(input.entityId, "entityId"),
    timestamp: toIsoMs(timestamp),
    changedFields:
      input.changedFields === undefined
        ? null
        : [...input.changedFields].sort(),
    previousValues:
      input.previousValues === undefined
        ? null
        : redactAuditValues(input.previousValues),
    newValues:
      input.newValues === undefined ? null : redactAuditValues(input.newValues),
    requestId: input.requestId ?? null,
    ip,
    userAgent: input.userAgent ?? null,
    prevHash: head?.hash ?? null,
  };
  return insertPlatformAuditLog(tx, {
    id: envelope.id,
    seq,
    actorId: envelope.actorId,
    actorType: input.actorType,
    action: envelope.action,
    entityType: envelope.entityType,
    entityId: envelope.entityId,
    timestamp,
    changedFields: envelope.changedFields,
    previousValues: envelope.previousValues,
    newValues: envelope.newValues,
    requestId: envelope.requestId,
    ip,
    userAgent: envelope.userAgent,
    prevHash: envelope.prevHash,
    hash: computeAuditHash(envelope),
  });
}
