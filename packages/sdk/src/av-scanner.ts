import type { Readable } from "node:stream";

/**
 * `AvScanner` — the antivirus provider port (spec `07` §5: AV scanning
 * in the upload pipeline is MANDATORY, not optional). Business code
 * injects the `AV_SCANNER` token; which engine sits behind it is a
 * deployment decision (`AV_SCANNER` env — `clamav` is the shipping
 * adapter, an additive compose service so the self-host baseline
 * stays Postgres-only, `14` §1).
 *
 * The verdict is binary for the caller: `clean` releases bytes to the
 * download gate; `infected` quarantines them (rows stay audit-visible,
 * bytes are never served). A scanner that is unreachable, misbehaving,
 * or unparsable throws {@link AvUnavailableError} — the service maps
 * that to the recorded fail-queued posture (the FileObject stays
 * `scanning`, never serves, and re-scans lazily at the next issuance
 * attempt).
 */

/** One scan verdict — the whole truth a caller needs. */
export type ScanVerdict =
  | { readonly status: "clean" }
  | { readonly status: "infected"; readonly signature: string };

export interface AvScanInput {
  /** The byte stream — impls stream to the engine (clamd INSTREAM
   *  class); 25 MB-class payloads are never buffered whole. */
  readonly stream: Readable;
}

/**
 * The scanner is unreachable, timed out, or returned an unparsable/
 * engine-level ERROR — the bytes could NOT be evaluated. Callers must
 * treat this as fail-queued: the FileObject stays `scanning` (never
 * `clean`, never served). Distinct from an `infected` verdict — an
 * unreachable scanner is not a clean bill and not a detection.
 */
export class AvUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AvUnavailableError";
  }
}

export interface AvScanner {
  scan(input: AvScanInput): Promise<ScanVerdict>;
}
