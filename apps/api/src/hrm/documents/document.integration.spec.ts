import "reflect-metadata";

import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createServer, type AddressInfo, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import { type StorageProvider } from "@myofficehrm/sdk";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import type {
  AuthPrincipal,
  ScopedGrant,
} from "../../shared/auth/principal.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { contentDisposition } from "../../shared/documents/filename.js";
import {
  DocumentRepository,
  type DocumentType,
} from "../../shared/documents/document.repository.js";
import {
  detectMime,
  evaluateUploadGate,
  parseAllowedMime,
} from "../../shared/documents/mime.js";
import { STORAGE_PROVIDER } from "../../shared/documents/storage-provider.js";
import {
  EMPLOYEE_DOCUMENT_BUCKET,
  StorageProviderMulterEngine,
  type StoredUpload,
} from "../../shared/documents/upload-storage.engine.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import {
  OrgRepository,
  SEED_SYSADMIN_ROLE_KEY,
} from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { EmployeeService } from "../employee/employee.service.js";
import { OrgService } from "../org/org.service.js";
import { DOCUMENT_ERROR_CODES } from "./document.errors.js";
import {
  DocumentService,
  type DocumentRequestMeta,
} from "./document.service.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";

/**
 * Documents acceptance suite (P2-T7 — spec `03` §8/§9/§10 + employee-
 * core §5 + `07` §5): upload → AV-scan → signed-serve, on the REAL
 * seam stack — the real `DocumentRepository`/`AuditWriter`/tenant
 * executor under RLS, the real `LocalDiskStorageProvider` against a
 * temp root, the real multer storage engine, and the REAL
 * `ClamAvScanner` adapter — the spec's only fake is a loopback TCP
 * server speaking clamd's INSTREAM framing (the engine itself lives
 * in the compose lane), so the wire protocol gets exercised end-to-
 * end on every upload.
 *
 * What it proves (the card's IMPORTANT list):
 *
 *  • THE GATE — bytes serve ONLY from `clean`: issuance 403s a
 *    quarantined file (EICAR proves the verdict path), 409s a still-
 *    `scanning` one (fail-queued posture), and the FETCH half re-
 *    checks — a token minted at `clean` dies 403 if the file leaves
 *    `clean`, and dies the moment its document archives (visibility
 *    rides first at BOTH gates).
 *  • Detected-MIME governs — a renamed mismatch (PNG declared as
 *    application/pdf) rejects 422 at `scanning` with NO row and NO
 *    bytes; a disallowed detected class rejects too.
 *  • storageKey is generated — the on-disk path is
 *    `<root>/employee-documents/<uuid>`; `originalName` never becomes
 *    a path segment (an `../../etc/passwd` name lands at the uuid).
 *  • Audit lands at ISSUANCE — `document.download.issued` on mint;
 *    `document.sensitive.read` on a non-owner read of a sensitive doc.
 *  • §10 domain profile — archive/purge/restore/unpurge/hardDelete
 *    write visibility columns ONLY (the pipeline `status` is never
 *    fabricated); hard delete retires doc row → file row → BYTES.
 *
 * DB-gated like the employee spec: needs BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL against a bootstrapped, migrated database.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();

/** The standard clean test-trigger — a scanner that flags this exact
 *  string is the documented proof path (real clamd flags it inside
 *  any container, including this UTF-8 text file). */
const EICAR =
  "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

const CSV_BYTES = Buffer.from("id,name\n1,Ada\n2,Grace\n", "utf8");
const EICAR_BYTES = Buffer.from(EICAR, "utf8");
const PDF_BYTES = Buffer.from(
  "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
  "utf8",
);
/** 1×1 PNG (valid signature + IHDR/IDAT/IEND) — file-type magic. */
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49,
  0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06,
  0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44,
  0x41, 0x54, 0x78, 0x9c, 0x62, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0d,
  0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42,
  0x60, 0x82,
]);
/** MZ-magic binary → detected `application/x-msdownload` — not on the
 *  allowlist either side. */
const EXE_BYTES = Buffer.from([
  0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff,
  0xff, 0x00, 0x00, 0xb8, 0x00, 0x00, 0x00,
]);
const BIG_BYTES = Buffer.alloc(2048, 0x41);

let app: INestApplicationContext;
let context: TenantContext;
let documents: DocumentService;
let repo: DocumentRepository;
let employees: EmployeeService;
let org: OrgService;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;
let tokens: AuthTokenService;
let storage: StorageProvider;
let engine: StorageProviderMulterEngine;
let storageRoot: string;

/** Fake clamd — a loopback TCP server speaking the INSTREAM framing
 *  the real `ClamAvScanner` drives (`zINSTREAM\0`, then `<u32be
 *  length><chunk>` frames, then a zero-length terminator), replying
 *  `stream: OK` or `stream: Eicar-Signature FOUND`. `clamdDown`
 *  simulates the engine outage: the socket dies unanswered, which
 *  the adapter maps to AvUnavailableError → the file queues at
 *  `scanning` (the fail-queued posture). */
let clamd: Server | undefined;
let clamdDown = false;

function startClamd(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => {
      if (clamdDown) {
        socket.destroy();
        return;
      }
      const received: Buffer[] = [];
      socket.on("data", (chunk: Buffer) => {
        received.push(chunk);
        const buf = Buffer.concat(received);
        if (
          buf.length < 10 ||
          buf.subarray(0, 10).toString("latin1") !== "zINSTREAM\0"
        ) {
          return;
        }
        const payload: Buffer[] = [];
        let offset = 10;
        let terminated = false;
        while (offset + 4 <= buf.length) {
          const len = buf.readUInt32BE(offset);
          if (len === 0) {
            terminated = true;
            break;
          }
          if (offset + 4 + len > buf.length) break;
          payload.push(buf.subarray(offset + 4, offset + 4 + len));
          offset += 4 + len;
        }
        if (!terminated) return;
        // Real clamd mirrors the command terminator — a `zINSTREAM\0`
        // command gets NUL-terminated replies; a `\n` ending would be a
        // wire lie (the adapter's NUL-strip exists because of exactly
        // this).
        socket.end(
          Buffer.concat(payload).includes("EICAR-STANDARD-ANTIVIRUS-TEST-FILE")
            ? "stream: Eicar-Signature FOUND\0"
            : "stream: OK\0",
        );
      });
      socket.on("error", () => {});
    });
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      clamd = server;
      resolve((server.address() as AddressInfo).port);
    });
  });
}

async function bootContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../hrm.module.js"),
  ]);
  // Global like the prod CryptoModule — the suite can't reach
  // catalog/'s CryptoModule (the element matrix); the in-memory key
  // store over the real env KEK satisfies SharedModule's DEK
  // consumers (the scope-groups shim, same shape).
  @Global()
  @Module({
    providers: [
      {
        provide: TenantDekService,
        useFactory: (): TenantDekService =>
          new TenantDekService(
            new InMemoryTenantKeyStore(),
            new EnvKmsProvider(parseKmsMasterKey(process.env.KMS_MASTER_KEY!)),
          ),
      },
    ],
    exports: [TenantDekService],
  })
  class SpecCryptoModule {}
  @Module({
    imports: [SharedModule, HrmModule, SpecCryptoModule],
  })
  class TestModule {}
  const ctx = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run(
    {
      tenantId: tenantId as TenantId,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "job",
    },
    fn,
  );
}

const META: DocumentRequestMeta = {
  ip: "203.0.113.10",
  userAgent: "document-spec/1.0",
  requestId: randomUUID(),
};

function actor(
  tenantId: string,
  extra: {
    permissions?: string[];
    roles?: string[];
    userId?: string;
    grants?: ScopedGrant[];
  } = {},
): AuthPrincipal {
  const permissions = new Set(
    extra.permissions ?? [
      "org:write",
      "employee:read",
      "employee:create",
      "identity:write",
      "documents:read",
      "documents:write",
      "documents:download",
      "documents:archive",
      "documents:restore",
      "documents:purge",
      "documents:hard-delete",
    ],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "document-spec@example.invalid",
      displayName: "Document Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(extra.roles ?? []),
    // P2-T8 — mirrors `loadPrincipal`: one unbounded grant holding the
    // same key set (a spec actor's flat set and scope never disagree).
    scope: {
      grants: extra.grants ?? [
        {
          roleKey: "spec",
          keys: permissions,
          scopeType: "all",

          scopeDepartmentId: null,
          scopeLocationId: null,
          scopeManagerId: null,
          scopeGroupId: null,
        },
      ],
    },
  };
}

function sysadmin(tenantId: string): AuthPrincipal {
  return actor(tenantId, { roles: [SEED_SYSADMIN_ROLE_KEY] });
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
}

const num = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

/** Minimal fixture — a legal entity + one hired employee (the real
 *  service paths; nothing is fixture-written). */
async function seedEmployee(tenantId: string) {
  const a = actor(tenantId);
  const entity = (
    await run(tenantId, () =>
      org.createLegalEntity(
        {
          name: `Doc Entity ${num("E")}`,
          code: num("ENT"),
          country: "LK",
          currencyCode: "LKR",
          timezone: "Asia/Colombo",
        },
        a,
        { ...META },
      ),
    )
  ).item;
  const hired = await run(tenantId, () =>
    employees.hire(
      {
        firstName: "Doc",
        lastName: `Holder-${num("N")}`,
        employeeNumber: num("EMP"),
        legalEntityId: entity.id,
        startDate: "2024-01-15",
      },
      a,
      META,
    ),
  );
  return hired.item;
}

/** The REAL multer engine path — streams `bytes` through the real
 *  storage provider under a generated key, exactly as the
 *  `FileInterceptor("file")` wiring does at the route. */
async function storeUpload(
  bytes: Buffer,
  opts: { originalname?: string; mimetype?: string } = {},
): Promise<StoredUpload> {
  const file = {
    fieldname: "file",
    originalname: opts.originalname ?? "spec-upload.bin",
    encoding: "7bit",
    mimetype: opts.mimetype ?? "application/octet-stream",
    stream: Readable.from(bytes),
  };
  return new Promise<StoredUpload>((resolve, reject) => {
    engine._handleFile(
      {} as never,
      file as never,
      (error?: unknown, info?: Partial<StoredUpload>) => {
        if (error !== undefined && error !== null) {
          reject(error instanceof Error ? error : new Error(String(error)));
          return;
        }
        resolve({
          ...file,
          size: info?.size ?? bytes.length,
          ...info,
        } as StoredUpload);
      },
    );
  });
}

/** Upload through the real pipeline — engine put + service (detect →
 *  gates → rows+audit → post-commit scan). */
async function uploadDoc(
  tenantId: string,
  employeeId: string,
  bytes: Buffer,
  opts: {
    originalname?: string;
    mimetype?: string;
    documentType?: DocumentType;
    sensitive?: boolean;
    actor?: AuthPrincipal;
  } = {},
) {
  const stored = await storeUpload(bytes, opts);
  return run(tenantId, () =>
    documents.upload(
      employeeId,
      {
        documentType: opts.documentType ?? "other",
        ...(opts.sensitive === undefined ? {} : { sensitive: opts.sensitive }),
      },
      stored,
      opts.actor ?? actor(tenantId),
      META,
    ),
  );
}

async function auditActions(tenantId: string): Promise<string[]> {
  return run(tenantId, () =>
    orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
  ).then((rows) => rows.map((r) => r.action));
}

/** The object path the real disk provider wrote — used to prove the
 *  generated-key layout AND byte retirement. */
function objectPath(storageKey: string): string {
  return join(storageRoot, EMPLOYEE_DOCUMENT_BUCKET, storageKey);
}

/** Objects on disk under the bucket — rejected uploads must leave the
 *  count UNCHANGED (the engine writes before the service gates, so
 *  the drop path is the thing under test). */
function objectCount(): number {
  const dir = join(storageRoot, EMPLOYEE_DOCUMENT_BUCKET);
  return existsSync(dir) ? readdirSync(dir).length : 0;
}

const seededUserIds: { tenantId: string; userId: string }[] = [];

async function seedUser(tenantId: string) {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Document Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  return user;
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  storageRoot = mkdtempSync(join(tmpdir(), "p2t7-files-"));
  process.env.FILE_STORAGE_ROOT = storageRoot;
  process.env.FILE_MAX_BYTES = "1024";
  // Point the real ClamAvScanner at the spec's fake engine before the
  // DI tree compiles — the binding reads env at provider-build time.
  process.env.AV_SCANNER = "clamav";
  process.env.CLAMAV_HOST = "127.0.0.1";
  process.env.CLAMAV_PORT = String(await startClamd());
  clamdDown = false;
  app = await bootContext();
  context = app.get(TenantContext);
  documents = app.get(DocumentService);
  repo = app.get(DocumentRepository);
  employees = app.get(EmployeeService);
  org = app.get(OrgService);
  orgRepo = app.get(OrgRepository);
  authRepo = app.get(AuthRepository);
  tokens = app.get(AuthTokenService);
  storage = app.get<StorageProvider>(STORAGE_PROVIDER);
  engine = new StorageProviderMulterEngine(storage);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  }
}, TEST_TIMEOUT);

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of [tenantA, tenantB]) {
      await run(tenantId, async () => {
        // Fixture seams — `purgeEmployeeData` now covers the doc
        // tables (employee_documents + file_objects RESTRICT their
        // employee) and orders dependents first.
        const employeeRepo = app.get(EmployeeRepository);
        await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
        await deleteTenantFixtureRows([tenantId]);
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
        await authRepo.deleteAllEvents();
      });
    }
  } finally {
    await app?.close();
    clamd?.close();
    rmSync(storageRoot, { recursive: true, force: true });
  }
});

describe("P2-T7 documents pipeline", () => {
  envIt(
    "upload → scan → clean → issue → fetch serves the exact bytes end-to-end",
    async () => {
      const employee = await seedEmployee(tenantA);
      const { item } = await uploadDoc(tenantA, employee.id, CSV_BYTES, {
        originalname: "people.csv",
        mimetype: "text/csv",
      });
      expect(item.file.status).toBe("clean");
      expect(item.file.mimeDetected).toBe("text/plain");
      expect(item.documentType).toBe("other");

      // The generated-key layout: <root>/employee-documents/<uuid> —
      // `people.csv` never appears as a path segment, and the row's
      // own storageKey is the on-disk name.
      const storageKey = await run(tenantA, () =>
        repo.withTx(
          async (tx) =>
            (await repo.findFileObjectById(tx, item.fileObjectId))!.storageKey,
        ),
      );
      expect(existsSync(objectPath(storageKey))).toBe(true);
      const dir = join(storageRoot, EMPLOYEE_DOCUMENT_BUCKET);
      const names = readdirSync(dir);
      expect(names).toHaveLength(1);
      expect(names[0]).toBe(storageKey);
      expect(names[0]).not.toContain("people.csv");
      expect(names[0]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );

      const a = actor(tenantA);
      const issued = await run(tenantA, () =>
        documents.issueDownload(item.id, a, META),
      );
      expect(issued.item.url).toMatch(/^\/files\/.+\/content\?token=.+/);

      const token = issued.item.url.split("token=")[1]!;
      const fileId = issued.item.url.split("/files/")[1]!.split("/")[0]!;
      const { file, stream } = await run(tenantA, () =>
        documents.fetchContent(fileId, token),
      );
      const chunks: Buffer[] = [];
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        chunks.push(chunk);
      }
      expect(Buffer.concat(chunks).equals(CSV_BYTES)).toBe(true);
      expect(file.status).toBe("clean");

      // Audit — issuance landed its row (the whole point of the
      // signed path), and upload + scan verdict landed theirs.
      const actions = await auditActions(tenantA);
      expect(actions).toContain("document.uploaded");
      expect(actions).toContain("document.file.scanned");
      expect(actions).toContain("document.download.issued");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "quarantine — an infected upload never issues (403) and its forged fetch is refused",
    async () => {
      const employee = await seedEmployee(tenantA);
      const { item } = await uploadDoc(tenantA, employee.id, EICAR_BYTES, {
        originalname: "notes.csv",
        mimetype: "text/csv",
      });
      // Rows stay (audit-visible disposition) — status is the block.
      expect(item.file.status).toBe("quarantined");
      const actions = await auditActions(tenantA);
      expect(actions).toContain("document.file.quarantined");

      await expectHttpError(
        run(tenantA, () =>
          documents.issueDownload(item.id, actor(tenantA), META),
        ),
        403,
        DOCUMENT_ERROR_CODES.DOCUMENT_QUARANTINED,
      );

      // No token can exist for a quarantined file — a hand-forged one
      // signed honestly still dies at the fetch-side status gate.
      const fileId = await run(tenantA, () =>
        repo.withTx(async (tx) => {
          const d = await repo.findEmployeeDocumentById(tx, item.id);
          return d!.fileObjectId;
        }),
      );
      const forged = await tokens.signFileToken(
        { sub: fileId, tid: tenantA },
        300,
      );
      await expectHttpError(
        run(tenantA, () => documents.fetchContent(fileId, forged)),
        403,
        DOCUMENT_ERROR_CODES.DOCUMENT_QUARANTINED,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "renamed mismatch rejects at scanning — PNG declared application/pdf leaves no row and no bytes",
    async () => {
      const employee = await seedEmployee(tenantA);
      const objectsBefore = objectCount();
      await expectHttpError(
        uploadDoc(tenantA, employee.id, PNG_BYTES, {
          originalname: "contract.pdf",
          mimetype: "application/pdf",
        }),
        422,
        DOCUMENT_ERROR_CODES.DOCUMENT_MIME_MISMATCH,
      );
      // Nothing persisted — the gate threw before a row existed and
      // the orphaned object was dropped.
      const listed = await run(tenantA, () =>
        documents.list(employee.id, { limit: 100 }, actor(tenantA), META),
      );
      expect(listed.items).toHaveLength(0);
      // The engine wrote the object before the gate ran — the reject
      // path must have dropped it: object count unchanged.
      expect(objectCount()).toBe(objectsBefore);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "type gates — a disallowed detected class and a disallowed declared class both reject 422",
    async () => {
      const employee = await seedEmployee(tenantA);
      const objectsBefore = objectCount();
      // Detected side: MZ binary → application/x-msdownload, off the list.
      await expectHttpError(
        uploadDoc(tenantA, employee.id, EXE_BYTES, {
          originalname: "report.pdf",
          mimetype: "application/pdf",
        }),
        422,
        DOCUMENT_ERROR_CODES.DOCUMENT_TYPE_NOT_ALLOWED,
      );
      // Declared side: text/plain is NOT an allowed declaration — the
      // canon vocabulary for text is text/csv.
      await expectHttpError(
        uploadDoc(tenantA, employee.id, CSV_BYTES, {
          originalname: "notes.txt",
          mimetype: "text/plain",
        }),
        422,
        DOCUMENT_ERROR_CODES.DOCUMENT_TYPE_NOT_ALLOWED,
      );
      expect(objectCount()).toBe(objectsBefore);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "size gate — over FILE_MAX_BYTES rejects 413 with no row and no bytes",
    async () => {
      const employee = await seedEmployee(tenantA);
      const objectsBefore = objectCount();
      expect(BIG_BYTES.length).toBeGreaterThan(1024);
      await expectHttpError(
        uploadDoc(tenantA, employee.id, BIG_BYTES, {
          originalname: "big.csv",
          mimetype: "text/csv",
        }),
        413,
        DOCUMENT_ERROR_CODES.DOCUMENT_TOO_LARGE,
      );
      expect(objectCount()).toBe(objectsBefore);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "fail-queued — scanner down leaves the file 'scanning': issuance 409s, and a later scan releases it",
    async () => {
      const employee = await seedEmployee(tenantA);
      clamdDown = true;
      try {
        const { item } = await uploadDoc(tenantA, employee.id, PDF_BYTES, {
          originalname: "contract.pdf",
          mimetype: "application/pdf",
        });
        expect(item.file.status).toBe("scanning");

        await expectHttpError(
          run(tenantA, () =>
            documents.issueDownload(item.id, actor(tenantA), META),
          ),
          409,
          DOCUMENT_ERROR_CODES.DOCUMENT_SCANNING,
        );
      } finally {
        clamdDown = false;
      }
      // The lazy rescan rides the NEXT issuance attempt — the queued
      // file reaches a verdict without a re-upload.
      const doc = (
        await run(tenantA, () =>
          documents.list(employee.id, { limit: 100 }, actor(tenantA), META),
        )
      ).items.at(-1)!;
      const issued = await run(tenantA, () =>
        documents.issueDownload(doc.id, actor(tenantA), META),
      );
      expect(issued.item.url).toContain("/content?token=");
      const after = await run(tenantA, () =>
        documents.get(doc.id, actor(tenantA), META),
      );
      expect(after.file.status).toBe("clean");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "fail-queued leaks no descriptor — the refused scan stream is destroyed",
    async () => {
      const employee = await seedEmployee(tenantA);
      // Watch `storage.get` — `driveScan` opens a real fs descriptor
      // per attempt; an unavailable scanner must not strand it.
      const captured: Readable[] = [];
      const originalGet = storage.get.bind(storage);
      const spy = vi.spyOn(storage, "get").mockImplementation(async (ref) => {
        const s = await originalGet(ref);
        captured.push(s);
        return s;
      });
      clamdDown = true;
      try {
        const { item } = await uploadDoc(tenantA, employee.id, CSV_BYTES, {
          originalname: "fd-leak.csv",
          mimetype: "text/csv",
        });
        expect(item.file.status).toBe("scanning");
        await expectHttpError(
          run(tenantA, () =>
            documents.issueDownload(item.id, actor(tenantA), META),
          ),
          409,
        );
      } finally {
        clamdDown = false;
        spy.mockRestore();
      }
      // Upload + the issuance-retry each opened a stream; every one
      // must be destroyed (Readable.from in-memory streams are never
      // captured here — only real `storage.get` opens).
      expect(captured.length).toBeGreaterThanOrEqual(2);
      for (const s of captured) expect(s.destroyed).toBe(true);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "gate order — visibility first: an archived document never issues, and an issued token dies on archive",
    async () => {
      const employee = await seedEmployee(tenantA);
      const { item } = await uploadDoc(tenantA, employee.id, CSV_BYTES, {
        originalname: "ok.csv",
        mimetype: "text/csv",
      });
      expect(item.file.status).toBe("clean");

      // Issue first, archive second — the minted token must not
      // resurrect bytes for a document that left the live layer.
      const issued = await run(tenantA, () =>
        documents.issueDownload(item.id, actor(tenantA), META),
      );
      await run(tenantA, () =>
        documents.archive(item.id, actor(tenantA), META),
      );

      await expectHttpError(
        run(tenantA, () =>
          documents.issueDownload(item.id, actor(tenantA), META),
        ),
        404,
        DOCUMENT_ERROR_CODES.NOT_FOUND,
      );

      const token = issued.item.url.split("token=")[1]!;
      const fileId = issued.item.url.split("/files/")[1]!.split("/")[0]!;
      await expectHttpError(
        run(tenantA, () => documents.fetchContent(fileId, token)),
        403,
        DOCUMENT_ERROR_CODES.FILE_TOKEN_INVALID,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "token binding — wrong file, foreign tenant, wrong purpose and a tampered JWT all refuse",
    async () => {
      const employee = await seedEmployee(tenantA);
      const { item } = await uploadDoc(tenantA, employee.id, CSV_BYTES, {
        originalname: "bind.csv",
        mimetype: "text/csv",
      });
      const fileId = item.fileObjectId;

      // Token for ANOTHER file.
      const other = await uploadDoc(tenantA, employee.id, PDF_BYTES, {
        originalname: "other.pdf",
        mimetype: "application/pdf",
      });
      const wrongFile = await tokens.signFileToken(
        { sub: other.item.fileObjectId, tid: tenantA },
        300,
      );
      await expectHttpError(
        run(tenantA, () => documents.fetchContent(fileId, wrongFile)),
        403,
        DOCUMENT_ERROR_CODES.FILE_TOKEN_INVALID,
      );

      // Honest signature, foreign tenant claim.
      const foreign = await tokens.signFileToken(
        { sub: fileId, tid: tenantB },
        300,
      );
      await expectHttpError(
        run(tenantA, () => documents.fetchContent(fileId, foreign)),
        403,
        DOCUMENT_ERROR_CODES.FILE_TOKEN_INVALID,
      );

      // An access token is not a file token (purpose pinning).
      const access = await tokens.signTenantAccessToken({
        sub: fileId,
        acct: randomUUID(),
        sid: randomUUID(),
        psid: randomUUID(),
        tid: tenantA,
      });
      await expectHttpError(
        run(tenantA, () => documents.fetchContent(fileId, access)),
        403,
        DOCUMENT_ERROR_CODES.FILE_TOKEN_INVALID,
      );

      // Garbage.
      await expectHttpError(
        run(tenantA, () => documents.fetchContent(fileId, "not-a-jwt")),
        403,
        DOCUMENT_ERROR_CODES.FILE_TOKEN_INVALID,
      );
    },
    TEST_TIMEOUT,
  );

  envIt(
    "sensitive — a non-owner read audits `document.sensitive.read`; the owner's does not",
    async () => {
      const employee = await seedEmployee(tenantA);
      const { item } = await uploadDoc(tenantA, employee.id, CSV_BYTES, {
        originalname: "id-copy.png",
        mimetype: "text/csv",
        documentType: "idCopy",
        sensitive: true,
      });

      const before = await auditActions(tenantA);
      await run(tenantA, () => documents.get(item.id, actor(tenantA), META));
      const after = await auditActions(tenantA);
      expect(after.length).toBe(before.length + 1);
      expect(after.at(-1)).toBe("document.sensitive.read");

      // §8.2's intersect — a group key never grants row visibility
      // alone: `documents:read` without a base read path
      // (`employee:read`/`team:read`/self) still 404s the parent row.
      const groupOnly = actor(tenantA, {
        permissions: ["documents:read"],
      });
      await expectHttpError(
        run(tenantA, () => documents.get(item.id, groupOnly, META)),
        404,
        DOCUMENT_ERROR_CODES.NOT_FOUND,
      );

      // The owning actor — linked userId resolves to the doc's
      // employee — reads clean (§8.2's non-owner rule skips them).
      const linkedUser = await seedUser(tenantA);
      const owner = actor(tenantA, { userId: linkedUser.id });
      const ownEntity = (
        await run(tenantA, () =>
          org.createLegalEntity(
            {
              name: `Own Ent ${num("E")}`,
              code: num("ENT"),
              country: "LK",
              currencyCode: "LKR",
              timezone: "Asia/Colombo",
            },
            owner,
            META,
          ),
        )
      ).item;
      const ownEmployee = (
        await run(tenantA, () =>
          employees.hire(
            {
              firstName: "Own",
              lastName: `Record-${num("N")}`,
              employeeNumber: num("EMP"),
              legalEntityId: ownEntity.id,
              startDate: "2024-01-15",
              userId: linkedUser.id,
            },
            owner,
            META,
          ),
        )
      ).item;
      const ownDoc = await uploadDoc(tenantA, ownEmployee.id, CSV_BYTES, {
        originalname: "own-id.png",
        mimetype: "text/csv",
        sensitive: true,
        actor: owner,
      });
      const beforeOwn = await auditActions(tenantA);
      await run(tenantA, () => documents.get(ownDoc.item.id, owner, META));
      const afterOwn = await auditActions(tenantA);
      expect(afterOwn.length).toBe(beforeOwn.length);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "visibility lifecycle — archive/purge/unpurge/restore/hard-delete stay domain-profile (status untouched, bytes retired)",
    async () => {
      const employee = await seedEmployee(tenantA);
      const { item } = await uploadDoc(tenantA, employee.id, CSV_BYTES, {
        originalname: "life.csv",
        mimetype: "text/csv",
      });
      const fileId = item.fileObjectId;
      const storageKey = await run(tenantA, () =>
        repo.withTx(
          async (tx) => (await repo.findFileObjectById(tx, fileId))!.storageKey,
        ),
      );
      expect(existsSync(objectPath(storageKey))).toBe(true);
      const a = actor(tenantA, {
        permissions: [
          // documents-admin — the parent row must be readable through
          // the employee surface (scope intersection: group keys gate
          // resources within rows a row-key reaches).
          "employee:read",
          "documents:read",
          "documents:write",
          "documents:download",
          "documents:archive",
          "documents:restore",
          "documents:purge",
          "documents:hard-delete",
        ],
      });

      await run(tenantA, () => documents.archive(item.id, a, META));
      let dto = await run(tenantA, () => documents.get(item.id, a, META));
      expect(dto.deletedAt).not.toBeNull();
      expect(dto.file.status).toBe("clean"); // visibility never fabricates pipeline state

      await run(tenantA, () => documents.purge(item.id, "spec purge", a, META));
      await expectHttpError(
        run(tenantA, () =>
          documents.update(item.id, { sensitive: true }, a, META),
        ),
        409,
        DOCUMENT_ERROR_CODES.DOCUMENT_INVALID_TRANSITION,
      );
      await expectHttpError(
        run(tenantA, () => documents.unpurge(item.id, a, META)),
        403,
      );
      await run(tenantA, () =>
        documents.unpurge(item.id, sysadmin(tenantA), META),
      );
      await run(tenantA, () => documents.restore(item.id, a, META));
      dto = await run(tenantA, () => documents.get(item.id, a, META));
      expect(dto.deletedAt).toBeNull();

      // Purged view is sysadmin-role-gated.
      await expectHttpError(
        run(tenantA, () =>
          documents.list(employee.id, { view: "purged", limit: 100 }, a, META),
        ),
        403,
      );

      // Hard delete retires doc → file row → BYTES.
      await run(tenantA, () => documents.hardDelete(item.id, a, META));
      await expectHttpError(
        run(tenantA, () => documents.get(item.id, a, META)),
        404,
      );
      const fileGone = await run(tenantA, () =>
        repo.withTx(
          async (tx) =>
            (await repo.findFileObjectById(tx, fileId)) === undefined,
        ),
      );
      expect(fileGone).toBe(true);
      expect(existsSync(objectPath(storageKey))).toBe(false);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "traversal — an `../../etc/passwd` originalName still lands at the generated key",
    async () => {
      const employee = await seedEmployee(tenantA);
      const { item } = await uploadDoc(tenantA, employee.id, CSV_BYTES, {
        originalname: "../../etc/passwd",
        mimetype: "text/csv",
      });
      expect(item.file.status).toBe("clean");
      const storageKey = await run(tenantA, () =>
        repo.withTx(
          async (tx) =>
            (await repo.findFileObjectById(tx, item.fileObjectId))!.storageKey,
        ),
      );
      expect(existsSync(objectPath(storageKey))).toBe(true);
      expect(existsSync(join(storageRoot, "etc", "passwd"))).toBe(false);
      expect(existsSync(join(storageRoot, "passwd"))).toBe(false);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "cross-tenant isolation — tenant B sees none of tenant A's documents or files",
    async () => {
      const employee = await seedEmployee(tenantA);
      const { item } = await uploadDoc(tenantA, employee.id, CSV_BYTES, {
        originalname: "iso.csv",
        mimetype: "text/csv",
      });
      await expectHttpError(
        run(tenantB, () => documents.get(item.id, actor(tenantB), META)),
        404,
      );
      await expectHttpError(
        run(tenantB, () =>
          documents.issueDownload(item.id, actor(tenantB), META),
        ),
        404,
      );
      // A token minted under A carries tid=A — under B's context the
      // fetch refuses before any row lookup.
      const issued = await run(tenantA, () =>
        documents.issueDownload(item.id, actor(tenantA), META),
      );
      const token = issued.item.url.split("token=")[1]!;
      const fileId = issued.item.url.split("/files/")[1]!.split("/")[0]!;
      await expectHttpError(
        run(tenantB, () => documents.fetchContent(fileId, token)),
        403,
      );
    },
    TEST_TIMEOUT,
  );
});

// ── Ungated unit checks — no DB needed ─────────────────────────────

describe("upload gate (pure)", () => {
  const allowed = parseAllowedMime(undefined);

  it("accepts canon pairs + the csv↔text equivalence", () => {
    for (const [declared, detected] of [
      ["application/pdf", "application/pdf"],
      ["image/png", "image/png"],
      ["text/csv", "text/plain"],
      ["text/csv", "text/csv"],
    ] as const) {
      expect(evaluateUploadGate(declared, detected, allowed).ok).toBe(true);
    }
  });

  it("rejects: undeclared, disallowed declared, disallowed detected, mismatch", () => {
    expect(evaluateUploadGate(null, "application/pdf", allowed)).toMatchObject({
      ok: false,
      reason: "declared-type",
    });
    expect(
      evaluateUploadGate("text/plain", "text/plain", allowed),
    ).toMatchObject({ ok: false, reason: "declared-type" });
    expect(
      evaluateUploadGate(
        "application/pdf",
        "application/x-msdownload",
        allowed,
      ),
    ).toMatchObject({ ok: false, reason: "detected-type" });
    expect(
      evaluateUploadGate("application/pdf", "image/png", allowed),
    ).toMatchObject({ ok: false, reason: "mismatch" });
    // csv equivalence is one-way — declared csv can't pair with binary.
    expect(
      evaluateUploadGate("text/csv", "application/pdf", allowed),
    ).toMatchObject({ ok: false, reason: "mismatch" });
  });

  it("FILE_ALLOWED_MIME replaces the code list wholesale", () => {
    const narrowed = parseAllowedMime("application/pdf, image/png");
    expect(
      evaluateUploadGate("application/pdf", "application/pdf", narrowed).ok,
    ).toBe(true);
    expect(evaluateUploadGate("text/csv", "text/plain", narrowed).ok).toBe(
      false,
    );
  });
});

describe("contentDisposition", () => {
  it("sanitizes — no raw name, no separators, no control bytes", () => {
    const h = contentDisposition('a/b\\c"d\r\n.pdf');
    expect(h.startsWith("attachment; ")).toBe(true);
    expect(h).not.toContain("\r");
    expect(h).not.toContain("\n");
    expect(h).toContain("filename*=UTF-8''");
  });

  it("empty-after-clean falls back to `download`", () => {
    expect(contentDisposition("\x00\x01")).toContain('filename="download"');
  });
});

describe("detectMime (real disk provider)", () => {
  envIt(
    "magic bytes win; delimiter text degrades to text/plain",
    async () => {
      const ref = {
        bucket: EMPLOYEE_DOCUMENT_BUCKET,
        key: randomUUID(),
      };
      await storage.put({ ...ref, stream: Readable.from(PNG_BYTES) });
      expect(await detectMime(storage, ref)).toBe("image/png");
      await storage.delete(ref);

      await storage.put({ ...ref, stream: Readable.from(CSV_BYTES) });
      expect(await detectMime(storage, ref)).toBe("text/plain");
      await storage.delete(ref);
    },
    TEST_TIMEOUT,
  );
});
