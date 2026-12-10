import {
  computeAuditHash,
  normalizeUuid,
  toIsoMs,
  type AuditChain,
  type AuditEnvelope,
} from "./canonical.js";

/**
 * Chain verification (P1-T7, spec 03 §8): recompute every row's hash
 * from its canonical fields and walk the linkage — seq order, prev_hash
 * equality, hash recomputation. Reports the FIRST divergence; a chain
 * is only as trustworthy as its earliest break.
 *
 * What it proves: any post-commit edit the chain was not rebuilt for —
 * a changed value, a deleted middle row (seq gap), a relinked tail.
 * What it cannot prove — the honesty bound the docs record: a DB-level
 * attacker who rewrites the whole TAIL can re-chain it (recompute every
 * hash from the edit forward) and nothing here disagrees. The chain is
 * tamper-EVIDENCE against ordinary edits, not tamper-PROOF against an
 * attacker who owns the database — that bound is why the runtime role
 * lost UPDATE/DELETE on these tables (the audit-chain grant posture).
 */

/** The stored-row shape both audit tables satisfy for verification. */
export interface AuditChainRow {
  tenantId?: string | null;
  id: string;
  seq: number | null;
  actorId: string | null;
  actorType: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  timestamp: Date;
  changedFields: unknown;
  previousValues: unknown;
  newValues: unknown;
  requestId: string | null;
  ip: unknown;
  userAgent: string | null;
  prevHash: string | null;
  hash: string;
}

export interface ChainDivergence {
  /** The chain position the break was found at (null for a NULL seq). */
  seq: number | null;
  /** The offending row's id — null when the row itself is missing. */
  id: string | null;
  reason: string;
}

export interface ChainVerifyResult {
  chain: AuditChain;
  ok: boolean;
  /** Rows examined (all rows when ok; up to the divergence when not). */
  rows: number;
  /** The chain head's hash when the chain verified — the export anchor. */
  head?: string;
  divergence?: ChainDivergence;
}

/** The canonical envelope for a STORED row — the verify-side twin of
 * the writer's build. `ip` arrives as Postgres's own inet text, so it
 * needs no re-normalization. */
function envelopeFromRow(row: AuditChainRow, chain: AuditChain): AuditEnvelope {
  return {
    v: 1,
    chain,
    id: normalizeUuid(row.id, "id"),
    tenantId:
      row.tenantId == null ? null : normalizeUuid(row.tenantId, "tenantId"),
    seq: row.seq as number,
    actorId:
      row.actorId === null ? null : normalizeUuid(row.actorId, "actorId"),
    actorType: row.actorType as AuditEnvelope["actorType"],
    action: row.action,
    entityType: row.entityType,
    entityId:
      row.entityId === null ? null : normalizeUuid(row.entityId, "entityId"),
    timestamp: toIsoMs(row.timestamp),
    changedFields: row.changedFields,
    previousValues: row.previousValues,
    newValues: row.newValues,
    requestId: row.requestId,
    ip: row.ip === null ? null : String(row.ip),
    userAgent: row.userAgent,
    prevHash: row.prevHash,
  };
}

/**
 * Verify `rows` in ascending chain order. Three checks per row:
 *   seq-order   — position i holds seq = i+1 (a delete leaves a gap;
 *                 a NULL seq — platform pre-chain rows — fails here)
 *   prev-link   — prevHash === previous row's stored hash (genesis: null)
 *   hash        — sha256(canonicalJson(envelope)) === stored hash
 */
export function verifyChain(
  rows: AuditChainRow[],
  chain: AuditChain,
): ChainVerifyResult {
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!;
    const fail = (reason: string): ChainVerifyResult => ({
      chain,
      ok: false,
      rows: i,
      divergence: { seq: row.seq, id: row.id, reason },
    });
    if (row.seq === null) {
      return fail("null-seq — a chained row must carry its chain position");
    }
    if (row.seq !== i + 1) {
      return fail(
        `seq-order — position ${i + 1} holds seq ${row.seq} ` +
          "(a gap means a row vanished or an out-of-band insert reordered)",
      );
    }
    const expectedPrev = i === 0 ? null : rows[i - 1]!.hash;
    if (row.prevHash !== expectedPrev) {
      return fail(
        `prev-link — prev_hash ${row.prevHash ?? "null"} ≠ ` +
          `predecessor's hash ${expectedPrev ?? "null"}`,
      );
    }
    if (computeAuditHash(envelopeFromRow(row, chain)) !== row.hash) {
      return fail(
        "hash — stored hash ≠ recomputed canonical hash (edited row)",
      );
    }
  }
  const head = rows[rows.length - 1]?.hash;
  return {
    chain,
    ok: true,
    rows: rows.length,
    ...(head === undefined ? {} : { head }),
  };
}
