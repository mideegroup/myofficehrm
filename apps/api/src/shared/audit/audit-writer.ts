import { randomUUID } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import {
  acquireAuditChainLock,
  canonicalInet,
  insertAuditLog,
  listAuditLogs,
  selectAuditChainHead,
  SYSTEM_PRINCIPAL_ID,
  type AuditLogRow,
  type BusinessAuditActorType,
} from "@myofficehrm/db-business";

import {
  TENANT_EXECUTOR,
  type BusinessTx,
  type TenantExecutor,
} from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import {
  computeAuditHash,
  normalizeOptionalUuid,
  normalizeUuid,
  toIsoMs,
  type AuditEnvelope,
} from "./canonical.js";
import { redactAuditValues } from "./redact.js";
import { verifyChain, type ChainVerifyResult } from "./verify.js";

/**
 * One audit entry — the caller's half of the chain row. Everything not
 * listed (id, seq, prevHash, hash, the chain binding) is computed by
 * the writer inside the lock; `actorId`, `actorType` and the payload
 * columns are the audited fact the caller must supply.
 */
export interface AuditEntryInput {
  /** `"domain.verb[.detail]"` — e.g. `user.password.change`. */
  action: string;
  /** The acting principal id; system_job entries default to the system principal. */
  actorId?: string;
  actorType: BusinessAuditActorType;
  entityType?: string;
  entityId?: string;
  /** Field names that changed — the writer stores them sorted. */
  changedFields?: string[];
  previousValues?: unknown;
  newValues?: unknown;
  requestId?: string;
  /** Caller ip — normalized through Postgres (`host(ip::inet)`). */
  ip?: string;
  userAgent?: string;
  /** Defaults to `new Date()` — writer-supplied, never a column default. */
  timestamp?: Date;
}

/**
 * The business-side audit writer (P1-T7, spec 03 §8 / 02 §3 — the
 * audit-interceptor seam): appends a hash-linked row inside the
 * CALLER's `withTenant()` transaction — the audit row commits or rolls
 * back with the state change it records, never post-commit (a
 * post-commit emitter would leave kill-window gaps: writes that
 * succeeded but were never audited).
 *
 * Same seam shape as `AuthRepository`/`EntitlementRepository`: the
 * executor + `TenantContext` arrive by DI; the tx is caller-supplied.
 * The append protocol inside {@link append}: advisory-lock the
 * per-tenant chain key (transaction-scoped — `pg_advisory_xact_lock`,
 * the T5 pool-leak lesson), read the head, compute `seq + 1`, bind
 * `prevHash`, canonical-hash the envelope, insert. The
 * `UNIQUE (tenant_id, seq)` index is the fork backstop if the lock is
 * ever skipped.
 */
@Injectable()
export class AuditWriter {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  /**
   * THE write path — call inside the `withTenant()` tx that carries the
   * audited state change. `tenantId` is explicit (the tx is already
   * RLS-scoped to it): the same value the executor bound.
   */
  async append(
    tx: BusinessTx,
    tenantId: string,
    input: AuditEntryInput,
  ): Promise<AuditLogRow> {
    await acquireAuditChainLock(tx, tenantId);
    const head = await selectAuditChainHead(tx);
    const seq = (head?.seq ?? 0) + 1;
    const id = randomUUID();
    const timestamp = input.timestamp ?? new Date();
    const actorId =
      input.actorId ??
      (input.actorType === "system_job" ? SYSTEM_PRINCIPAL_ID : undefined);
    const ip =
      input.ip === undefined ? null : await canonicalInet(tx, input.ip);
    const envelope: AuditEnvelope = {
      v: 1,
      chain: "business.audit_logs",
      id: normalizeUuid(id, "id"),
      tenantId: normalizeUuid(tenantId, "tenantId"),
      seq,
      actorId: normalizeOptionalUuid(actorId, "actorId"),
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
    return insertAuditLog(tx, tenantId, {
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
      createdBy: envelope.actorId,
    });
  }

  /**
   * The decorator seam (spec 02 §3): run `fn` inside one tenant tx with
   * an `emit` that queues entries into the SAME transaction — audit
   * output can never escape the state change's atomic unit.
   */
  async withAudit<T>(
    tenantId: string,
    fn: (
      tx: BusinessTx,
      emit: (entry: AuditEntryInput) => Promise<AuditLogRow>,
    ) => Promise<T>,
  ): Promise<T> {
    return this.executor.withTenant(tenantId, (tx) =>
      fn(tx, (entry) => this.append(tx, tenantId, entry)),
    );
  }

  /** Ambient-tenant append in its own tx — job/system events. */
  async record(input: AuditEntryInput): Promise<AuditLogRow> {
    return this.recordFor(this.context.require().tenantId, input);
  }

  /** Explicit-tenant append in its own tx (jobs carry tenant_id). */
  async recordFor(
    tenantId: string,
    input: AuditEntryInput,
  ): Promise<AuditLogRow> {
    return this.executor.withTenant(tenantId, (tx) =>
      this.append(tx, tenantId, input),
    );
  }

  /**
   * Recompute-and-verify for one tenant chain (the `audit verify`
   * command's engine): walks every stored row — seq order, prev_hash
   * linkage, canonical-hash recomputation — and reports the first
   * divergence. See verify.ts for what this proves and the tail-
   * rewrite bound it cannot.
   */
  async verifyFor(tenantId: string): Promise<ChainVerifyResult> {
    const rows = await this.executor.withTenant(tenantId, (tx) =>
      listAuditLogs(tx),
    );
    return verifyChain(rows, "business.audit_logs");
  }
}
