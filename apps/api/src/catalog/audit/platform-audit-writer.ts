import { randomUUID } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import {
  acquirePlatformAuditLock,
  canonicalPlatformInet,
  insertPlatformAuditLog,
  listPlatformAuditLogs,
  listTenants,
  selectPlatformAuditHead,
  type PlatformAuditLogRow,
  type PlatformExecutor,
  type PlatformTx,
} from "@myofficehrm/db-catalog";

import {
  AuditWriter,
  type AuditEntryInput,
} from "../../shared/audit/audit-writer.js";
import {
  computeAuditHash,
  normalizeOptionalUuid,
  normalizeUuid,
  toIsoMs,
  type AuditEnvelope,
} from "../../shared/audit/canonical.js";
import { redactAuditValues } from "../../shared/audit/redact.js";
import {
  verifyChain,
  type ChainVerifyResult,
} from "../../shared/audit/verify.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";

/**
 * The catalog-side audit writer (P1-T7, spec 03 §8 PlatformAuditLog):
 * the same chain mechanics as the business AuditWriter, bound to the
 * GLOBAL platform chain — one advisory-lock key, one prev_hash linkage
 * across the whole table, `tenantId` null in every envelope.
 *
 * The audited write is any platform action a tenant should never have
 * to take on faith — provisioning lifecycle, entitlement/license
 * changes (spec 14 §6 "no silent operator access"). Call inside the
 * platform transaction carrying the audited write: the row commits or
 * rolls back with it, never post-commit.
 *
 * Lives in `catalog/`: the platform executor is constructed and
 * consumed only inside this module — business code has no import path
 * to it (AGENTS.md structural asymmetry, lint-enforced).
 */
@Injectable()
export class PlatformAuditWriter {
  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly executor: PlatformExecutor,
    @Inject(AuditWriter) private readonly auditWriter: AuditWriter,
  ) {}

  /**
   * THE write path — call inside the `platform.transaction()` carrying
   * the audited write. Chain-head lock → seq + 1 → prevHash bind →
   * canonical hash → insert; the `UNIQUE (seq)` index (migration 0026)
   * is the fork backstop if the lock is ever skipped.
   */
  async append(
    tx: PlatformTx,
    input: AuditEntryInput,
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
        input.newValues === undefined
          ? null
          : redactAuditValues(input.newValues),
      requestId: input.requestId ?? null,
      ip,
      userAgent: input.userAgent ?? null,
      prevHash: head?.hash ?? null,
    };
    return insertPlatformAuditLog(tx, {
      id: envelope.id,
      seq,
      actorId: envelope.actorId,
      actorType: envelope.actorType,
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

  /** Own-tx convenience — a platform write that isn't joining one. */
  async record(input: AuditEntryInput): Promise<PlatformAuditLogRow> {
    return this.executor.transaction((tx) => this.append(tx, input));
  }

  /**
   * Recompute-and-verify for the global platform chain — the platform
   * half of `audit verify`. Reads outside a transaction: the chain is
   * append-only, so a consistent read is a plain ordered select.
   */
  async verify(): Promise<ChainVerifyResult> {
    const rows = await this.executor.run((db) => listPlatformAuditLogs(db));
    return verifyChain(rows, "catalog.platform_audit_logs");
  }

  /**
   * Whole-deployment verification — the `audit verify` default: the
   * platform chain plus every tenant's business chain (enumerated via
   * `catalog.tenants`). `ok` requires every chain to hold.
   *
   * Tenants are enumerated and verified sequentially — fine at Phase-1
   * scale; add pagination/bounded parallelism before running this
   * against a large fleet.
   */
  async verifyAll(): Promise<{
    ok: boolean;
    platform: ChainVerifyResult;
    tenants: { tenantId: string; result: ChainVerifyResult }[];
  }> {
    const platform = await this.verify();
    const tenants = await this.executor.run((db) => listTenants(db));
    const results: { tenantId: string; result: ChainVerifyResult }[] = [];
    for (const t of tenants) {
      results.push({
        tenantId: t.id,
        result: await this.auditWriter.verifyFor(t.id),
      });
    }
    return {
      ok: platform.ok && results.every((r) => r.result.ok),
      platform,
      tenants: results,
    };
  }
}
