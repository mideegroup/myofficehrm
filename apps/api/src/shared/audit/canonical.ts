import { createHash } from "node:crypto";

/**
 * Canonical audit-hash serialization (P1-T7, spec 03 §8).
 *
 * THE CONTRACT an independent verifier re-implements: `hash` is the
 * hex-encoded SHA-256 of `canonicalJson(envelope)` where the envelope
 * is the object below — keys in exactly this order is NOT required
 * (canonicalJson sorts object keys recursively, so any key order
 * serializes identically), but the VALUE set is normative: every key
 * listed must be present (`null` where the column is null), and no
 * other keys may appear.
 *
 * Column normalization, applied by the writer and re-applied by the
 * verifier on read-back — the invariant is `canonicalize(write) ===
 * canonicalize(stored)`:
 *
 *   v             literal 1 — the envelope version, bump on any
 *                 field-set change (an old verifier then fails loudly
 *                 instead of silently agreeing on a stale layout)
 *   chain         "business.audit_logs" | "catalog.platform_audit_logs"
 *                 — binds a row's hash to its chain: a copied row can
 *                 never pass as a member of the other chain
 *   id            lowercase RFC-4122 uuid text
 *   tenantId      lowercase uuid text — business rows only; null on
 *                 platform rows (the column does not exist there)
 *   seq           the chain position, integer starting at 1
 *   actorId       lowercase uuid text | null
 *   actorType     business: "user" | "api_user" | "system_job" | "support";
 *                 platform chain (pre-PR-C): "user" | "apikey" | "system"
 *   action        the action string, verbatim
 *   entityType    string | null
 *   entityId      lowercase uuid text | null
 *   timestamp     ISO-8601 UTC, millisecond precision
 *                 (`Date.prototype.toISOString()`); writer-supplied —
 *                 a µs-precision now() from Postgres could never be
 *                 reproduced byte-identically
 *   changedFields array of field names, sorted (the writer sorts;
 *                 jsonb preserves array order so read-back matches)
 *   previousValues  the REDACTED jsonb payload (see redact.ts) | null
 *   newValues       the REDACTED jsonb payload | null
 *   requestId     string | null
 *   ip            canonical inet text — Postgres's own output
 *                 (`host(ip::inet)`): lowercase compressed IPv6,
 *                 mask stripped | null
 *   userAgent     string | null
 *   prevHash      the previous chain row's hash — 64 lowercase hex
 *                 chars, or null on the chain's first row (seq 1)
 *
 * `canonicalJson` (below) is the JSON serialization rules: object keys
 * sorted by UTF-16 code units recursively, arrays order-preserved,
 * JSON.stringify escaping for strings, numbers via JSON.stringify
 * (IEEE-754 shortest round-trip — deterministic in every JS engine).
 * jsonb's internal key reorder is irrelevant: canonicalization
 * re-sorts on both the write and the verify path.
 */
export type AuditChain = "business.audit_logs" | "catalog.platform_audit_logs";

export const AUDIT_ENVELOPE_VERSION = 1 as const;

export interface AuditEnvelope {
  v: typeof AUDIT_ENVELOPE_VERSION;
  chain: AuditChain;
  id: string;
  tenantId: string | null;
  seq: number;
  actorId: string | null;
  actorType:
    "user" | "api_user" | "system_job" | "support" | "apikey" | "system";
  action: string;
  entityType: string | null;
  entityId: string | null;
  timestamp: string;
  changedFields: unknown;
  previousValues: unknown;
  newValues: unknown;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  prevHash: string | null;
}

/** Recursive key-sorted JSON — the canonical byte form the hash binds. */
export function canonicalJson(value: unknown): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
    case "number":
    case "string":
      return JSON.stringify(value);
    case "object":
      break;
    default:
      throw new Error(
        `audit payload is not JSON-safe (${typeof value}) — values ` +
          `must round-trip through JSON before they can be chained`,
      );
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as never)[k])}`)
    .join(",")}}`;
}

export function computeAuditHash(envelope: AuditEnvelope): string {
  return createHash("sha256")
    .update(canonicalJson(envelope), "utf8")
    .digest("hex");
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Postgres uuid output is lowercase dashed — normalize + fail loudly. */
export function normalizeUuid(value: string, field: string): string {
  const normalized = value.toLowerCase();
  if (!UUID_RE.test(normalized)) {
    throw new Error(
      `audit field ${field} is not a uuid: ${JSON.stringify(value)}`,
    );
  }
  return normalized;
}

export function normalizeOptionalUuid(
  value: string | undefined,
  field: string,
): string | null {
  return value === undefined ? null : normalizeUuid(value, field);
}

/**
 * Millisecond ISO-8601 — the only timestamp form the chain accepts.
 * The stored timestamptz round-trips to a Date; the verifier applies
 * the same conversion, so write-side and read-side bytes agree.
 */
export function toIsoMs(value: Date): string {
  return value.toISOString();
}

/**
 * Force an audit payload through the JSON gate: Dates become ISO
 * strings, undefined leaves drop out, and anything not JSON-safe
 * (bigint, symbol, function) throws — an audit row that cannot be
 * serialized canonically must never be written.
 */
export function toJsonValue<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
