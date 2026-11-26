import { createWriteStream, createReadStream } from "node:fs";
import { mkdir, stat, unlink } from "node:fs/promises";
import { join, normalize, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";

import { ConfigService } from "@nestjs/config";

import {
  StorageNotFoundError,
  StorageUnavailableError,
  type StorageObject,
  type StorageProvider,
  type StoragePutInput,
  type StorageRef,
} from "@myofficehrm/sdk";

import type { Env } from "../config/env.schema.js";

/**
 * `STORAGE_PROVIDER` — the DI token for the object-storage vendor seam
 * (spec `02` §2). Business code injects this token and nothing else;
 * which backend sits behind it is a deployment decision
 * (`FILE_STORAGE_PROVIDER` env: `local` | `s3`).
 */
export const STORAGE_PROVIDER = "STORAGE_PROVIDER";

/**
 * `LocalDiskStorageProvider` — the shipping impl (`14` §1: the
 * self-host baseline is Postgres-only; "no S3 — local disk via
 * StorageProvider"). Layout: `<root>/<bucket>/<key>` — the generated
 * uuid key is the ONLY path segment; `originalName` never touches the
 * filesystem (employee-core §5.1's traversal kill). Bytes stream to
 * disk — a 25 MB upload is never buffered whole in memory.
 *
 * Key safety is structural, not convention: `key` MUST be a uuid —
 * anything else rejects before a path is computed, so a caller
 * passing client-derived text fails closed rather than traversing.
 */
export class LocalDiskStorageProvider implements StorageProvider {
  constructor(private readonly root: string) {}

  private readonly KEY_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  private pathFor(ref: StorageRef): string {
    if (!this.KEY_RE.test(ref.key)) {
      // The seam's contract is generated keys only — a non-uuid key is
      // a contract violation, refused before it can become a path.
      throw new StorageUnavailableError(
        "LocalDiskStorageProvider refuses non-generated storage keys",
      );
    }
    const dir = resolve(this.root, ref.bucket);
    if (!dir.startsWith(resolve(this.root) + sep)) {
      // `bucket` is server-controlled (a constant per FileObject
      // class), but belt-and-suspenders: a bucket escaping the root is
      // a traversal — refuse it identically.
      throw new StorageUnavailableError(
        "LocalDiskStorageProvider refuses a bucket outside the storage root",
      );
    }
    return join(dir, normalize(ref.key));
  }

  async put(input: StoragePutInput): Promise<StorageObject> {
    const target = this.pathFor(input);
    await mkdir(join(target, ".."), { recursive: true });
    // `wx` — a generated key is never overwritten: a collision means
    // the generator repeated itself, which is a defect to surface,
    // not a write to silently clobber.
    const out = createWriteStream(target, { flags: "wx" });
    try {
      await pipeline(input.stream, out);
    } catch (error) {
      await unlink(target).catch(() => {});
      throw error;
    }
    return { size: (await stat(target)).size };
  }

  async get(ref: StorageRef): Promise<Readable> {
    const stream = createReadStream(this.pathFor(ref));
    // Surface ENOENT as the typed seam error — the serve path maps it
    // to the file-row/storage drift case instead of leaking a syscall.
    await new Promise<void>((resolveOpen, rejectOpen) => {
      stream.once("open", () => resolveOpen());
      stream.once("error", (error: NodeJS.ErrnoException) => {
        rejectOpen(
          error.code === "ENOENT"
            ? new StorageNotFoundError(
                `storage object absent (${ref.bucket}/${ref.key.slice(0, 8)}…)`,
              )
            : error,
        );
      });
    });
    return stream;
  }

  async delete(ref: StorageRef): Promise<void> {
    // Idempotent by contract — cleanup paths race retries.
    await unlink(this.pathFor(ref)).catch(() => {});
  }
}

/**
 * `S3StorageProvider` — the recorded seam for the hosted tier
 * (`02` §2's S3-compatible option). Deliberately a fail-closed stub
 * until the tier lands — the {@link SaasKmsProvider} posture:
 * `FILE_STORAGE_PROVIDER=s3` selects it, every op reports the seam
 * honestly rather than silently falling back to a backend the
 * deployment did not configure.
 */
export class S3StorageProvider implements StorageProvider {
  private unavailable(): never {
    throw new StorageUnavailableError(
      "FILE_STORAGE_PROVIDER=s3 but the S3-compatible adapter is not " +
        "implemented — the seam is recorded (02 §2); no bytes may " +
        "flow until the real adapter lands",
    );
  }
  // `async` on every op — a synchronous throw escapes the multer
  // engine's promise chain (it only `.catch`es rejections); a rejected
  // promise is the contract-honest refusal.
  async put(): Promise<StorageObject> {
    this.unavailable();
  }
  async get(): Promise<Readable> {
    this.unavailable();
  }
  async delete(): Promise<void> {
    this.unavailable();
  }
}

/**
 * Provider selection binding (`07` §5 / `14` §1). Self-host = local
 * disk under `FILE_STORAGE_ROOT`. A missing root directory is created
 * lazily at put; a `local` root is never a boot gate (same "not
 * configured is an honest state" posture as the KMS binding).
 */
// Literal object (not `: Provider` — the wide union would hide
// `.provide`, which module exports/inject lists index on).
export const storageProviderBinding = {
  provide: STORAGE_PROVIDER,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>): StorageProvider => {
    const kind = config.get("FILE_STORAGE_PROVIDER", { infer: true });
    if (kind === "s3") {
      return new S3StorageProvider();
    }
    const root = config.get("FILE_STORAGE_ROOT", { infer: true });
    return new LocalDiskStorageProvider(root);
  },
};
