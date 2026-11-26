import { randomUUID } from "node:crypto";
import type { Readable } from "node:stream";

import type { Request } from "express";

import type { StorageProvider, StorageRef } from "@myofficehrm/sdk";

/** The one FileObject class this card owns — the row's `bucket` and the
 *  provider's top-level namespace. Imports/branding get their own
 *  buckets with their owning cards. */
export const EMPLOYEE_DOCUMENT_BUCKET = "employee-documents";

/** The structural slice of a multipart file part multer hands the
 *  storage engine — multer 2.x ships no types and `@types/multer`
 *  isn't in the tree; the engine contract is duck-typed at runtime
 *  (`_handleFile`/`_removeFile` callback signatures). */
interface MultipartFile {
  readonly fieldname: string;
  readonly originalname: string;
  readonly encoding: string;
  readonly mimetype: string;
  /** The part's byte stream — busboy truncates it at the configured
   *  `fileSize` limit and emits `limit`. */
  readonly stream: Readable;
  readonly size?: number;
}

interface StoredFileInfo {
  fieldname?: string;
  originalname?: string;
  encoding?: string;
  mimetype?: string;
  size?: number;
  storageKey?: string;
  bucket?: string;
}

/** `req.file` after this engine ran — multer merges the cb info into
 *  the part record. `originalname` is display-only text (never a
 *  storage path segment, never a log field). */
export interface StoredUpload {
  readonly fieldname: string;
  readonly originalname: string;
  readonly encoding: string;
  readonly mimetype: string;
  readonly size: number;
  /** The generated storage key (uuid) the bytes landed under. */
  readonly storageKey: string;
  readonly bucket: string;
}

/**
 * Multer `StorageEngine` that streams the multipart body straight into
 * the {@link StorageProvider} under a GENERATED key — the 25 MB cap
 * is enforced by busboy's `fileSize` limit (which truncates the part
 * stream and reports `LIMIT_FILE_SIZE` → Nest's 413), so bytes never
 * buffer in memory and never touch a temp path. `originalname` stays
 * on the multipart record only; the engine never reads it for the
 * key (employee-core §5.1 — generated keys only).
 */
export class StorageProviderMulterEngine {
  constructor(private readonly provider: StorageProvider) {}

  _handleFile(
    _req: Request,
    file: MultipartFile,
    cb: (error?: unknown, info?: StoredFileInfo) => void,
  ): void {
    const ref: StorageRef = {
      bucket: EMPLOYEE_DOCUMENT_BUCKET,
      key: randomUUID(),
    };
    // busboy truncates at the configured limit — the partial object is
    // dropped once the (truncated) put settles; multer's own error path
    // reports LIMIT_FILE_SIZE to the request either way.
    let limited = false;
    file.stream.once("limit", () => {
      limited = true;
    });
    this.provider
      .put({ ...ref, stream: file.stream })
      .then(async (object) => {
        if (limited) await this.provider.delete(ref);
        return object;
      })
      .then((object) =>
        cb(null, {
          size: object.size,
          storageKey: ref.key,
          bucket: ref.bucket,
        }),
      )
      .catch((error: unknown) => cb(error));
  }

  /** multer's cleanup path (e.g. a rejected/aborted upload mid-pipe) —
   *  idempotent per the provider contract. */
  _removeFile(
    _req: Request,
    file: MultipartFile & Partial<StoredUpload>,
    cb: (error: Error | null) => void,
  ): void {
    if (file.storageKey === undefined || file.bucket === undefined) {
      cb(null);
      return;
    }
    this.provider
      .delete({ bucket: file.bucket, key: file.storageKey })
      .then(() => cb(null))
      .catch(() => cb(null));
  }
}
