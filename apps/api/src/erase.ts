import "reflect-metadata";

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { NestFactory } from "@nestjs/core";
import type { LogLevel } from "@nestjs/common";

import {
  assertSchemaCoveredByManifest,
  connectErasure,
  ERASURE_MANIFEST,
  eraseAccountRows,
  eraseSubjectRows,
  findAccountForErasure,
  eraseTenantRows,
  exportSubjectRows,
  exportTenantRows,
  findTenantForErasure,
  latestMigrationName,
  resolveEraseSubject,
  resolveErasureDsn,
  tombstoneTenant,
  type ErasureFileRef,
  type ErasureResult,
  type ErasureSubject,
  type ErasureTableRows,
  type ErasureTenant,
} from "@myofficehrm/db-business";
import type { StorageProvider, StorageRef } from "@myofficehrm/sdk";

import { PlatformAuditWriter } from "./catalog/audit/platform-audit-writer.js";
import { DEK_FIELD_VERSION } from "./shared/crypto/envelope.js";
import {
  TenantDekService,
  type EncryptedField,
} from "./shared/crypto/tenant-dek.service.js";
import { STORAGE_PROVIDER } from "./shared/documents/storage-provider.js";

/**
 * The scoped-erasure operator surface (P2-T14 — adr/0007 cond 12,
 * `03` §11, `14` §5) — the `invite.ts`/`provision.ts` sibling. Boots
 * the real module graph (application context, no HTTP listener) for
 * the catalog-side services, and drives the MIGRATION-TIER erasure
 * engine in `@myofficehrm/db-business` for every business/catalog
 * row operation.
 *
 *   pnpm -F @myofficehrm/api erase export  --tenant <slug> \
 *     [--employee <id>] [--out <dir-or-file>]
 *   pnpm -F @myofficehrm/api erase subject --tenant <slug> \
 *     --employee <id> --confirm <employee-id> [--skip-export] [--out …]
 *   pnpm -F @myofficehrm/api erase tenant  --tenant <slug> \
 *     --confirm <slug> [--skip-export] [--out <dir-or-file>]
 *   pnpm -F @myofficehrm/api erase account --account <uuid> \
 *     --confirm <uuid> [--anonymize-tenants]   (adr/0008 tombstone)
 *   [--dsn <url>] — overrides ERASURE_DATABASE_URL →
 *                   MIGRATION_DATABASE_URL resolution.
 *
 * On the compose install the migration-tier credential never lives in
 * the api env (adr/0007 cond 3) — pass it at the call site:
 *   docker compose exec -e ERASURE_DATABASE_URL=… api \
 *     node dist/erase.js export --tenant acme --out /tmp
 *
 * The credential rule (recorded `14` §5 ruling): `app_runtime` CANNOT
 * erase — it holds no DELETE on `audit_logs`/`lifecycle_events`/
 * `compensation_records` (append-only so runtime can't rewrite
 * history) and `compensation_records` subject PII is plaintext. This
 * command runs the owner-tier connection the grant discipline exists
 * to bound — `app.current_tenant_id` pinned (FORCE applies to the
 * owner too) AND explicit `tenant_id` predicates. Never pg_dump,
 * never whole-DB (`03` §11).
 *
 * Export-before-delete is mandatory (`14` §5 "automatically before
 * deletion"): `subject`/`tenant` produce the artifact first;
 * `--skip-export` is the recorded operator acknowledgement.
 * Destructive verbs need a typed `--confirm` (the slug / employee id)
 * — a mistyped slug must not wipe a tenant.
 *
 * The export artifact is a CREDENTIAL-bearing object: decrypted
 * `dek1.` fields, session/token metadata, file bytes as base64. The
 * report prints its PATH, never its contents.
 */
const LOG_LEVELS: readonly LogLevel[] = ["warn", "error", "fatal"];
const DEK_PREFIX = `${DEK_FIELD_VERSION}.`;

function flagValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  const v = process.argv[i + 1];
  if (v === undefined || v.startsWith("--")) return undefined;
  return v;
}

function flagSet(name: string): boolean {
  return process.argv.includes(name);
}

function usage(): never {
  console.error(
    "usage: erase export  --tenant <slug> [--employee <id>] " +
      "[--out <dir|file.json>]\n" +
      "       erase subject --tenant <slug> --employee <id> " +
      "--confirm <employee-id> [--skip-export] [--out …]\n" +
      "       erase tenant  --tenant <slug> --confirm <slug> " +
      "[--skip-export] [--out …] [--id <tenant-uuid>]\n" +
      "       erase account --account <uuid> --confirm <uuid> " +
      "[--anonymize-tenants]\n" +
      "       [--dsn <url>] overrides ERASURE_DATABASE_URL → " +
      "MIGRATION_DATABASE_URL",
  );
  process.exit(1);
}

// ── Export artifact assembly ────────────────────────────────────────

interface ExportFileEntry {
  bucket: string;
  key: string;
  originalName: string;
  sizeBytes: number;
  sha256: string;
  base64: string;
}

interface ExportBundle {
  formatVersion: 1;
  kind: "tenant" | "subject";
  generatedAt: string;
  manifestVersion: number;
  migrationLedger: string | null;
  tenant: { id: string; slug: string; name: string; status: string };
  subject: { employeeId: string; userId: string | null } | null;
  tables: Record<string, Record<string, unknown>[]>;
  files: ExportFileEntry[];
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/**
 * `dek1.` columns export DECRYPTED under the tenant DEK — the export
 * is the subject's data in usable form (`14` §5); sealing it in
 * `dek1.` would make the artifact useless. The decrypt is gated to
 * this operator path — never a runtime API surface.
 */
async function decryptExportFields(
  tables: Record<string, Record<string, unknown>[]>,
  tenantId: string,
  dek: TenantDekService,
): Promise<void> {
  for (const [qualified, field] of Object.entries(
    ERASURE_MANIFEST.encryptedColumns,
  )) {
    const rows = tables[`business.${qualified.split(".")[0]}`];
    const column = qualified.split(".")[1]!;
    if (rows === undefined || column === undefined) continue;
    for (const row of rows) {
      const value = row[column];
      if (typeof value === "string" && value.startsWith(DEK_PREFIX)) {
        row[column] = await dek.decryptField({
          tenantId,
          field: field as EncryptedField,
          ciphertext: value,
        });
      }
    }
  }
}

/** File rows (or refs) → byte entries — read through the storage
 *  provider; a missing byte set surfaces in the report, not the row
 *  export. */
async function collectFileEntries(
  storage: StorageProvider,
  rows: Record<string, unknown>[],
): Promise<{ entries: ExportFileEntry[]; failures: string[] }> {
  const entries: ExportFileEntry[] = [];
  const failures: string[] = [];
  for (const row of rows) {
    const ref: StorageRef = {
      bucket: row["bucket"] as string,
      key: row["storage_key"] as string,
    };
    try {
      const bytes = await streamToBuffer(await storage.get(ref));
      entries.push({
        bucket: ref.bucket,
        key: ref.key,
        originalName: (row["original_name"] as string) ?? ref.key,
        sizeBytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        base64: bytes.toString("base64"),
      });
    } catch (err) {
      failures.push(
        `${ref.bucket}/${ref.key}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
  return { entries, failures };
}

async function writeArtifact(
  out: string | undefined,
  stem: string,
  bundle: ExportBundle,
): Promise<string> {
  const target =
    out !== undefined && out.endsWith(".json")
      ? out
      : join(out ?? ".", `${stem}.json`);
  // The artifact holds DECRYPTED credentials + PII — operator-only
  // permissions from creation (a shared --out dir must not expose it).
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  await writeFile(target, `${JSON.stringify(bundle, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return target;
}

// ── Verb implementations ────────────────────────────────────────────

interface ErasureCtx {
  dek: TenantDekService;
  storage: StorageProvider;
  audit: PlatformAuditWriter;
}

async function runExport(
  ctx: ErasureCtx,
  client: Awaited<ReturnType<typeof connectErasure>>,
  tenant: ErasureTenant,
  subject: ErasureSubject | null,
  out: string | undefined,
): Promise<{ artifact: string; failures: string[]; files: number }> {
  const rows: ErasureTableRows =
    subject === null
      ? await exportTenantRows(client, tenant)
      : await exportSubjectRows(client, tenant.id, subject);
  const tables = { ...rows.business, ...rows.catalog };
  await decryptExportFields(tables, tenant.id, ctx.dek);
  const fileRows = tables["business.file_objects"] ?? [];
  const { entries, failures } = await collectFileEntries(ctx.storage, fileRows);
  const bundle: ExportBundle = {
    formatVersion: 1,
    kind: subject === null ? "tenant" : "subject",
    generatedAt: new Date().toISOString(),
    manifestVersion: ERASURE_MANIFEST.version,
    migrationLedger: await latestMigrationName(client),
    tenant: {
      id: tenant.id,
      slug: tenant.slug,
      name: tenant.name,
      status: tenant.status,
    },
    subject:
      subject === null
        ? null
        : { employeeId: subject.employeeId, userId: subject.userId },
    tables,
    files: entries,
  };
  const artifact = await writeArtifact(
    out,
    `erasure-${tenant.slug}-${bundle.kind}-${Date.now()}`,
    bundle,
  );
  return { artifact, failures, files: entries.length };
}

/** Best-effort byte deletes — row deletes already committed; failures
 *  land in the report (provider.delete is documented idempotent). */
async function deleteFileBytes(
  storage: StorageProvider,
  refs: ErasureFileRef[],
): Promise<{ deleted: number; failures: string[] }> {
  let deleted = 0;
  const failures: string[] = [];
  for (const ref of refs) {
    try {
      await storage.delete({ bucket: ref.bucket, key: ref.storageKey });
      deleted += 1;
    } catch (err) {
      failures.push(
        `${ref.bucket}/${ref.storageKey}: ` +
          `${err instanceof Error ? err.message : err}`,
      );
    }
  }
  return { deleted, failures };
}

/**
 * `erase account` — the catalog Account-erasure operator path (adr/0008,
 * `03` §11): a TOMBSTONE (status='deleted', credentials scrubbed,
 * account-owned children deleted, auth-event emails scrubbed). The
 * precondition is zero non-revoked tenant principals — or
 * `--anonymize-tenants` anonymises each one first in the same
 * transaction. `platform_audit_logs`/`platform_deks` are never touched;
 * the erasure itself lands on the platform chain.
 */
async function runAccountErasure(): Promise<void> {
  const accountId = flagValue("--account");
  if (accountId === undefined) usage();
  if (flagValue("--confirm") !== accountId) {
    console.error(
      "erase account requires --confirm <account-id> re-typed verbatim",
    );
    process.exit(1);
  }
  const anonymizeTenants = flagSet("--anonymize-tenants");
  const dsn = resolveErasureDsn(flagValue("--dsn"));
  process.env.JOBS_RUNNER_ENABLED ??= "false";
  const { AppModule } = await import("./app.module.js");
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: [...LOG_LEVELS],
  });
  const client = await connectErasure(dsn);
  try {
    const account = await findAccountForErasure(client, accountId);
    if (account === undefined) {
      throw new Error(`erase: no account '${accountId}'`);
    }
    await assertSchemaCoveredByManifest(client);
    const result = await eraseAccountRows(client, accountId, {
      anonymizeTenants,
    });
    await app.get(PlatformAuditWriter).record({
      action: "account.erase",
      actorType: "system_job",
      entityType: "account",
      entityId: accountId,
      newValues: {
        accountId,
        anonymizeTenants,
        deleted: result.deleted,
        retained: result.retained,
      },
      userAgent: "erase.js",
    });
    const report = {
      ok: true as const,
      verb: "account" as const,
      account: { id: accountId, status: "deleted" },
      deleted: result.deleted,
      retained: result.retained,
      notes: result.notes,
    };
    await new Promise<void>((resolvePromise) => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`, () =>
        resolvePromise(),
      );
    });
    process.exitCode = 0;
  } finally {
    await client.end();
    await app.close();
  }
}

async function main(): Promise<void> {
  const verb = process.argv[2];
  if (verb === "account") return runAccountErasure();
  if (verb !== "export" && verb !== "subject" && verb !== "tenant") usage();
  const slug = flagValue("--tenant");
  if (slug === undefined) usage();
  const employeeId = flagValue("--employee");
  // subject REQUIRES --employee; export takes it optionally; the
  // tenant verb never does.
  if (verb === "subject" && employeeId === undefined) usage();
  if (verb === "tenant" && employeeId !== undefined) usage();
  const skipExport = flagSet("--skip-export");
  const out = flagValue("--out");
  // --id binds a specific tenants row when a tombstone released the
  // slug and a replacement claimed it — slug-only resolution refuses
  // ambiguous matches (see findTenantForErasure).
  const id = flagValue("--id");
  const dsn = resolveErasureDsn(flagValue("--dsn"));

  const confirm = flagValue("--confirm");
  if (verb === "subject" && confirm !== employeeId) {
    console.error(
      "erase subject requires --confirm <employee-id> re-typed verbatim",
    );
    process.exit(1);
  }

  // Load-bearing ordering (same as invite.ts): JOBS_RUNNER_ENABLED
  // must be pinned BEFORE AppModule's dynamic import freezes env.
  process.env.JOBS_RUNNER_ENABLED ??= "false";
  const { AppModule } = await import("./app.module.js");

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: [...LOG_LEVELS],
  });
  const client = await connectErasure(dsn);
  try {
    const ctx: ErasureCtx = {
      dek: app.get(TenantDekService),
      storage: app.get<StorageProvider>(STORAGE_PROVIDER),
      audit: app.get(PlatformAuditWriter),
    };

    const tenant = await findTenantForErasure(client, slug, {
      // `erase tenant` resolves tombstones: a run that died between
      // the row delete and the DEK shred re-drives idempotently.
      includeDeleting: verb === "tenant",
      ...(id === undefined ? {} : { id }),
    });
    if (tenant === undefined) {
      throw new Error(`erase: no live tenant for slug '${slug}'`);
    }
    // --confirm re-types the destruction target — checked against the
    // RESOLVED slug so `--id` binding can't launder a stale `--tenant`
    // into the wrong confirmation.
    if (verb === "tenant" && confirm !== tenant.slug) {
      throw new Error(
        "erase tenant requires --confirm <slug> re-typed verbatim",
      );
    }
    const subject: ErasureSubject | null =
      employeeId === undefined
        ? null
        : ((await resolveEraseSubject(client, tenant.id, employeeId)) ?? null);
    if (verb === "subject" && subject === null) {
      throw new Error(
        `erase: no employee '${employeeId}' for tenant '${slug}'`,
      );
    }
    if (verb === "export" && employeeId !== undefined && subject === null) {
      throw new Error(
        `erase: no employee '${employeeId}' for tenant '${slug}'`,
      );
    }

    // Quiesce BEFORE export: the committed tombstone stops new
    // requests/jobs re-establishing tenant context, so the export
    // snapshots a frozen tenant — a live write can no longer slip a
    // file in between the snapshot and the delete walk.
    if (verb === "tenant") {
      // The manifest guard runs BEFORE the tombstone commits — a
      // schema-older-binary refusal after quiesce would strand the
      // tenant inaccessible with all its data intact.
      await assertSchemaCoveredByManifest(client);
      await tombstoneTenant(client, tenant);
    }

    let artifact: string | undefined;
    let exportFailures: string[] = [];
    let filesExported: number | undefined;
    if (!skipExport) {
      const exported = await runExport(ctx, client, tenant, subject, out);
      artifact = exported.artifact;
      exportFailures = exported.failures;
      filesExported = exported.files;
    }
    // A file that failed to export (decrypt failure, unreadable
    // storage object) is one the archive DOESN'T hold — deleting it
    // anyway is permanent data loss. Destructive verbs refuse;
    // --skip-export is the recorded waiver. Tombstoned tenants stay
    // quiesced for the re-run.
    if (verb !== "export" && exportFailures.length > 0) {
      throw new Error(
        `erase: ${exportFailures.length} file(s) failed to export — ` +
          `refusing to delete unarchived bytes; fix the failure or ` +
          `re-run with --skip-export`,
      );
    }

    let result: ErasureResult | undefined;
    let dekRowsShredded: number | undefined;
    if (verb === "subject" && subject !== null) {
      result = await eraseSubjectRows(client, tenant.id, subject);
    } else if (verb === "tenant") {
      result = await eraseTenantRows(client, tenant);
      // Crypto-shred AFTER the row walk commits — the card-named
      // contract (`14` §5 composes erasure over shred); a run dying
      // between stays re-drivable (`--tenant` resolves tombstones).
      dekRowsShredded = await ctx.dek.shred(tenant.id);
    }

    // The erasure itself lands on the GLOBAL platform chain — `14`
    // §6's "no silent operator access" over the destructive verbs.
    // This write runs BEFORE the byte sweep on purpose: the collected
    // fileRefs persist here, on the only artifact that survives a run
    // dying mid-sweep — a re-driven `erase` re-collects zero refs once
    // the rows are gone, and bucket-per-category storage can't
    // distinguish orphaned keys. `id`+`bucket`+`storageKey` only —
    // `originalName` stays out (the filename is subject PII). The
    // residual window — a crash between the erase commit and this
    // write — leaves refs unrecorded; nothing narrower exists without
    // the audit write joining the engine's pg tx.
    await ctx.audit.record({
      action: `tenant.erase.${verb}`,
      actorType: "system_job",
      entityType: "tenant",
      entityId: tenant.id,
      newValues: {
        tenantId: tenant.id,
        slug: tenant.slug,
        subject:
          subject === null
            ? null
            : { employeeId: subject.employeeId, userId: subject.userId },
        artifact: artifact ?? null,
        exportSkipped: skipExport,
        deleted: result?.deleted ?? null,
        retained: result?.retained ?? null,
        dekRowsShredded: dekRowsShredded ?? null,
        fileRefs:
          result?.fileRefs.map(({ id, bucket, storageKey }) => ({
            id,
            bucket,
            storageKey,
          })) ?? null,
      },
      userAgent: "erase.js",
    });

    // Storage-byte delete LAST — failures land only on the stdout
    // report, but the refs they need are durable on the chain above.
    let byteDelete: { deleted: number; failures: string[] } | undefined;
    if (result !== undefined) {
      byteDelete = await deleteFileBytes(ctx.storage, result.fileRefs);
    }

    const report = {
      ok: true as const,
      verb,
      tenant: {
        id: tenant.id,
        slug: tenant.slug,
        // The delete walk tombstones — report the landed state.
        status: verb === "tenant" ? "deleting" : tenant.status,
      },
      subject:
        subject === null
          ? undefined
          : { employeeId: subject.employeeId, userId: subject.userId },
      artifact,
      exportSkipped: skipExport,
      deleted: result?.deleted,
      retained: result?.retained,
      dekRowsShredded,
      files: {
        exported: filesExported,
        bytesDeleted: byteDelete?.deleted,
        failures: [...exportFailures, ...(byteDelete?.failures ?? [])],
      },
      notes: result?.notes ?? [],
    };
    await new Promise<void>((resolvePromise) => {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`, () =>
        resolvePromise(),
      );
    });
    process.exitCode = 0;
  } finally {
    await client.end();
    await app.close();
  }
}

main().catch((error: unknown) => {
  console.error("erase failed", error instanceof Error ? error.message : error);
  process.exit(1);
});
