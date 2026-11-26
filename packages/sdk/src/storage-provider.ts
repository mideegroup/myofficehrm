import type { Readable } from "node:stream";

/**
 * `StorageProvider` — the object-storage vendor seam (spec `02` §2;
 * `07` §5 file security; `14` §1: the self-host baseline ships NO S3 —
 * local disk is the default impl and stays Postgres-only).
 *
 * What it abstracts: byte custody for `FileObject` rows. The provider
 * knows nothing about tenants, documents, or scan state — callers
 * bind semantics through the object reference (`bucket` + `key`) and
 * the `file_objects` row carries every security attribute (status,
 * detected MIME, size).
 *
 * **Generated keys only** (`employee-core` §5.1 — the traversal kill):
 * `key` is server-generated (uuid); no path segment EVER derives from
 * `originalName` or any other client input. Implementations MUST treat
 * `key` as opaque but may rely on it being path-safe.
 *
 * Premium/vendor implementations register against THIS interface —
 * business code must never couple to a vendor client (same posture as
 * {@link KMSProvider}).
 */

/** The locator every operation binds — bucket + generated key. */
export interface StorageRef {
  /** Logical namespace (e.g. `employee-documents`); impls map it to a
   *  top-level container/prefix. */
  readonly bucket: string;
  /** Server-generated object key — uuid-class, path-safe, never
   *  derived from client input. */
  readonly key: string;
}

export interface StoragePutInput extends StorageRef {
  /** The byte stream — impls stream to the backend; 25 MB-class
   *  payloads must NOT be buffered whole in memory. */
  readonly stream: Readable;
}

export interface StorageObject {
  /** Bytes written/persisted — authoritative `sizeBytes` source. */
  readonly size: number;
}

/**
 * The provider is absent or unusable — e.g. `FILE_STORAGE_PROVIDER=s3`
 * selected while the S3 adapter is still a recorded stub. Callers must
 * treat this as fail-closed: the upload cannot proceed (same posture
 * as {@link KmsUnavailableError} — an honest state, never a boot crash
 * and never a silent no-op).
 */
export class StorageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageUnavailableError";
  }
}

/** The addressed object does not exist in the backend. */
export class StorageNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StorageNotFoundError";
  }
}

export interface StorageProvider {
  /**
   * Store the object under the generated key. Returns the byte count
   * actually persisted — the row records THIS number, not a header.
   */
  put(input: StoragePutInput): Promise<StorageObject>;

  /**
   * Open the object for reading — a fresh stream per call; the caller
   * destroys it (head-read detection needs only the first bytes).
   * Throws {@link StorageNotFoundError} when the object is absent.
   */
  get(ref: StorageRef): Promise<Readable>;

  /**
   * Remove the object. Missing objects are NOT an error — cleanup
   * paths (rejected uploads, hard deletes) race retries and must stay
   * idempotent.
   */
  delete(ref: StorageRef): Promise<void>;
}
