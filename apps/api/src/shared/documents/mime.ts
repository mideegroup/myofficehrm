import { fileTypeFromStream } from "file-type";

import type { StorageProvider, StorageRef } from "@myofficehrm/sdk";

/**
 * MIME detection + the §5.1 type gate (employee-core [DECIDED]):
 *
 *  • `mimeDetected` is sniffed — `file-type` magic-byte detection
 *    over the stored stream; no signature found degrades to a UTF-8
 *    text probe (`text/plain`) else `application/octet-stream`.
 *    The DECLARED type never influences detection.
 *  • The allowlist governs what MAY be accepted; detected types in
 *    the list pass, `text/plain` is the recorded text-class member
 *    (a real csv is plain text — magic-byte detectors return
 *    nothing for it).
 *  • Match rule ([DECIDED] mismatch → reject): exact equality, or
 *    the csv/text equivalence — declared `text/csv` accepts detected
 *    `text/plain`/`text/csv` (the detection layer cannot distinguish
 *    them, and both serve as attachment+nosniff).
 *
 * The allowlist is code + `FILE_ALLOWED_MIME` deployment override
 * (per §5.1: config-level, never tenant-editable data — widening is
 * a code/config change, which is the point).
 */

/** The canon V1 allowlist (employee-core §5.1 [DECIDED]). */
export const DEFAULT_ALLOWED_MIME: readonly string[] = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "text/csv",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
];

/** Detected types that satisfy the `text/csv` declaration — magic-
 *  byte detection returns nothing for delimiter text, so the UTF-8
 *  probe's `text/plain` is the only signal a real CSV produces. */
const TEXT_EQUIVALENT = new Set(["text/plain", "text/csv"]);

/** A detected type acceptable under the allowlist — the listed set
 *  plus the text-class member (csv's only reachable detection). */
function detectedAllowed(detected: string, allowed: Set<string>): boolean {
  return allowed.has(detected) || detected === "text/plain";
}

export type UploadGateVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /** `type` = a disallowed content class; `mismatch` = the
       *  declared/detected disagreement. */
      readonly reason: "declared-type" | "detected-type" | "mismatch";
      readonly declared: string | null;
      readonly detected: string;
    };

/** Pure gate — unit-spec'd without storage. `declared` is untrusted
 *  input (`mimeDeclared`); `detected` is the sniffed result. */
export function evaluateUploadGate(
  declared: string | null,
  detected: string,
  allowed: Set<string>,
): UploadGateVerdict {
  const declaredNorm = declared?.trim().toLowerCase() ?? null;
  const detectedNorm = detected.trim().toLowerCase();
  if (declaredNorm === null || !allowed.has(declaredNorm)) {
    return {
      ok: false,
      reason: "declared-type",
      declared: declaredNorm,
      detected: detectedNorm,
    };
  }
  if (!detectedAllowed(detectedNorm, allowed)) {
    return {
      ok: false,
      reason: "detected-type",
      declared: declaredNorm,
      detected: detectedNorm,
    };
  }
  if (declaredNorm === detectedNorm) return { ok: true };
  if (declaredNorm === "text/csv" && TEXT_EQUIVALENT.has(detectedNorm)) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: "mismatch",
    declared: declaredNorm,
    detected: detectedNorm,
  };
}

const HEAD_BYTES = 8192;

async function readHead(
  provider: StorageProvider,
  ref: StorageRef,
  bytes: number,
): Promise<Buffer> {
  const stream = await provider.get(ref);
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= bytes) break;
    }
  } finally {
    stream.destroy();
  }
  return Buffer.concat(chunks).subarray(0, bytes);
}

/** UTF-8-decodable with no C0 control bytes (except \t \n \r) and no
 *  NUL — the delimiter-text probe. A binary blob fails fatally. */
function isLikelyText(head: Buffer): boolean {
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(head);
  } catch {
    return false;
  }
  for (const byte of head) {
    if (byte === 0x00) return false;
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) {
      return false;
    }
  }
  return head.length > 0;
}

/**
 * Sniff the stored object's MIME — magic bytes via `file-type` over a
 * fresh stream (it reads only what it needs; OOXML zip inspection
 * included), then the text probe on a head read when no signature
 * matched. Detected governs — declared never reaches this function.
 */
export async function detectMime(
  provider: StorageProvider,
  ref: StorageRef,
): Promise<string> {
  const stream = await provider.get(ref);
  const detected = await fileTypeFromStream(stream).finally(() =>
    stream.destroy(),
  );
  if (detected !== undefined) return detected.mime;
  const head = await readHead(provider, ref, HEAD_BYTES);
  return isLikelyText(head) ? "text/plain" : "application/octet-stream";
}

/** `FILE_ALLOWED_MIME` env → the effective allowlist (deployment
 *  override replaces the code list wholesale — an operator decision,
 *  not an additive grant). */
export function parseAllowedMime(raw: string | undefined): Set<string> {
  const list =
    raw === undefined
      ? DEFAULT_ALLOWED_MIME
      : raw
          .split(",")
          .map((m) => m.trim().toLowerCase())
          .filter((m) => m !== "");
  return new Set(list);
}
