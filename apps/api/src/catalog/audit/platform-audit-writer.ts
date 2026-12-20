import { Inject, Injectable } from "@nestjs/common";

import {
  listPlatformAuditLogs,
  listTenantAuditPlacements,
  selectTenantAuditPlacement,
  type PlatformAuditLogRow,
  type PlatformExecutor,
  type PlatformTx,
} from "@myofficehrm/db-catalog";

import { AuditWriter } from "../../shared/audit/audit-writer.js";
import {
  verifyChain,
  type ChainVerifyResult,
} from "../../shared/audit/verify.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";
import {
  appendPlatformAuditEntry,
  type PlatformAuditEntryInput,
} from "./platform-audit-entry.js";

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
   * canonical hash → insert; the `UNIQUE (seq)` index (the platform_audit_logs create migration)
   * is the fork backstop if the lock is ever skipped.
   */
  async append(
    tx: PlatformTx,
    input: PlatformAuditEntryInput,
  ): Promise<PlatformAuditLogRow> {
    return appendPlatformAuditEntry(tx, input);
  }

  /** Own-tx convenience — a platform write that isn't joining one. */
  async record(input: PlatformAuditEntryInput): Promise<PlatformAuditLogRow> {
    return this.executor.transaction((tx) => this.append(tx, input));
  }

  /**
   * Recompute-and-verify for the global platform chain — the platform
   * half of `audit verify`. Reads outside a transaction by default: the
   * chain is append-only, so a consistent read is a plain ordered
   * select. A caller already inside a platform transaction may pass it
   * to verify exactly that transaction's visible row-set (the forensic
   * regression seam — never a partition or a bypass).
   */
  async verify(tx?: PlatformTx): Promise<ChainVerifyResult> {
    const rows =
      tx === undefined
        ? await this.executor.run((db) => listPlatformAuditLogs(db))
        : await listPlatformAuditLogs(tx);
    return verifyChain(rows, "catalog.platform_audit_logs");
  }

  /**
   * Single-tenant verification for the `audit verify --tenant` operator
   * form. Placement comes from the catalog audit-placement read, which
   * intentionally includes erasure tombstones; a missing row deliberately
   * falls back to the normal live-only routing path so absent placement
   * still fails closed instead of assuming `default`.
   */
  async verifyTenant(tenantId: string): Promise<ChainVerifyResult> {
    const placement = await this.executor.run((db) =>
      selectTenantAuditPlacement(db, tenantId),
    );
    if (placement === undefined) {
      return this.auditWriter.verifyFor(tenantId);
    }
    return this.auditWriter.verifyForTrustedPlacement(tenantId, placement);
  }

  /**
   * Whole-deployment verification — the `audit verify` default: the
   * platform chain plus every tenant's business chain (enumerated via
   * `catalog.tenants`, including erasure tombstones). `ok` requires every
   * chain to hold.
   *
   * The enumeration read carries placement and the verifier passes it into
   * the tenant-scoped read as trusted operator placement. That keeps audit
   * verification available after erasure without weakening the normal
   * live-only tenant directory or bypassing the routing executor's cluster
   * checks.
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
    const tenants = await this.executor.run((db) =>
      listTenantAuditPlacements(db),
    );
    const results: { tenantId: string; result: ChainVerifyResult }[] = [];
    for (const t of tenants) {
      results.push({
        tenantId: t.id,
        result: await this.auditWriter.verifyForTrustedPlacement(t.id, t),
      });
    }
    return {
      ok: platform.ok && results.every((r) => r.result.ok),
      platform,
      tenants: results,
    };
  }
}
