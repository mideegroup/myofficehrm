import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { TenantId } from "@myofficehrm/types";
import {
  attemptAuditRowDelete,
  attemptAuditRowUpdate,
  insertAuditLog,
  listAuditLogs,
  type AuditLogRow,
} from "@myofficehrm/db-business";

import { AuthRepository } from "../auth/auth.repository.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../crypto/env-kms.provider.js";
import { TenantDekService } from "../crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../crypto/tenant-key-store.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import { specTenantDirectory } from "../jobs/spec-tenant-directory.js";
import { deleteTenantFixtureRows } from "../testing/owner-fixture-teardown.js";
import { seedActorPrincipalFixtures } from "../testing/principal-fixtures.js";
import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { AuditWriter, type AuditEntryInput } from "./audit-writer.js";
import { REDACTED } from "./redact.js";

/**
 * The business-side audit-chain suite (P1-T7, spec 03 §8): append
 * serialization under concurrency (no fork), same-tx atomicity
 * (rollback leaves no row), the redaction marker proof, the grant
 * posture (app_runtime cannot UPDATE/DELETE), the fork backstop
 * (UNIQUE (tenant_id, seq)), and the divergence classes the verifier
 * flags — every tamper an `app_runtime`-level attacker can actually
 * reach is an INSERT, so forged rows carry each divergence signature.
 *
 * The honesty bound recorded in docs/architecture/audit.md: a DB-level
 * attacker (owner/superuser) rewriting the whole TAIL can re-chain it
 * and the verifier agrees — the chain is tamper-EVIDENCE, not
 * tamper-proof; the grant posture is what puts the classic tamper
 * primitives out of the runtime role's reach at all.
 *
 * DB-gated like the executor/auth suites: needs BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL against a bootstrapped, migrated database (CI
 * `integration` provides both). Runs through the real Nest DI tree;
 * append/verify paths are the production ones. Audit rows persist past
 * teardown BY DESIGN — the append-only posture means spec rows remain
 * valid chain members (fictional data only). Tenant ids are per-run
 * random, so a rerun verifies fresh chains; stale tampered chains only
 * surface to `audit verify` (whole-deployment) on a reused database.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();
const tenantFork = randomUUID();
const tenantTamper = randomUUID();

function directoryRecord(tenantId: string) {
  return {
    id: tenantId as TenantId,
    slug: `spec-audit-${tenantId.slice(0, 8)}`,
    name: "Spec Audit Tenant",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  };
}

// Read live by the directory double — audit tests mint one additional
// chain-scoped tenant mid-file, so `run` registers it before first use.
const directoryTenants = [
  directoryRecord(tenantA),
  directoryRecord(tenantB),
  directoryRecord(tenantFork),
  directoryRecord(tenantTamper),
];
const directoryModule = specTenantDirectory(directoryTenants);

let app: INestApplicationContext;
let context: TenantContext;
let executor: TenantExecutor;
let audit: AuditWriter;
let repo: AuthRepository;

async function boot(): Promise<INestApplicationContext> {
  const [{ SharedModule }] = await Promise.all([import("../shared.module.js")]);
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
  @Module({ imports: [SharedModule, SpecCryptoModule, directoryModule] })
  class TestAuditModule {}
  const ctx = await NestFactory.createApplicationContext(TestAuditModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  if (
    !directoryTenants.some((tenant) => tenant.id === (tenantId as TenantId))
  ) {
    directoryTenants.push(directoryRecord(tenantId));
  }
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

function entry(over: Partial<AuditEntryInput> = {}): AuditEntryInput {
  return {
    action: "spec.probe",
    actorType: "system_job",
    entityType: "spec",
    ...over,
  };
}

async function rowsFor(tenantId: string): Promise<AuditLogRow[]> {
  return executor.withTenant(tenantId, (tx) => listAuditLogs(tx));
}

/** Walk the drizzle cause chain for a pg error code. */
function pgCode(error: unknown): string | undefined {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null; depth += 1) {
    if (typeof current !== "object") return undefined;
    const code = (current as { code?: string }).code;
    if (typeof code === "string") return code;
    current = (current as { cause?: unknown }).cause;
  }
  return undefined;
}

beforeAll(async () => {
  if (!DB) return;
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await boot();
  context = app.get(TenantContext);
  executor = app.get(TENANT_EXECUTOR);
  audit = app.get(AuditWriter);
  repo = app.get(AuthRepository);
  for (const tenantId of [tenantA, tenantB, tenantFork, tenantTamper]) {
    await run(tenantId, () => seedActorPrincipalFixtures(repo));
  }
});

afterAll(async () => {
  await deleteTenantFixtureRows([tenantA, tenantB, tenantFork, tenantTamper]);
  await app?.close();
});

describe("business audit chain (P1-T7)", () => {
  envIt(
    "concurrent same-tenant appends serialize into one contiguous chain — no fork",
    async () => {
      const N = 8;
      await Promise.all(
        Array.from({ length: N }, (_, i) =>
          audit.recordFor(
            tenantA,
            entry({
              action: "spec.concurrent",
              newValues: { attempt: i },
            }),
          ),
        ),
      );
      const rows = await rowsFor(tenantA);
      expect(rows).toHaveLength(N);
      expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      // Linkage: genesis prev_hash null, every later row links its head.
      expect(rows[0]!.prevHash).toBeNull();
      for (let i = 1; i < N; i += 1) {
        expect(rows[i]!.prevHash).toBe(rows[i - 1]!.hash);
      }
      const result = await audit.verifyFor(tenantA);
      expect(result.ok).toBe(true);
      expect(result.rows).toBe(N);
      expect(result.head).toBe(rows[N - 1]!.hash);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "a rolled-back business tx leaves no audit row — same-tx atomicity",
    async () => {
      await expect(
        executor.withTenant(tenantB, async (tx) => {
          await audit.append(tx, tenantB, entry({ action: "spec.rollback" }));
          throw new Error("simulated kill-window — tx aborts after append");
        }),
      ).rejects.toThrow("simulated kill-window");
      expect(await rowsFor(tenantB)).toHaveLength(0);
      expect((await audit.verifyFor(tenantB)).rows).toBe(0);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "request metadata lands normalized — requestId, canonical inet, userAgent",
    async () => {
      await audit.recordFor(
        tenantB,
        entry({
          action: "spec.meta",
          requestId: "req-spec-1",
          // IPv6-mapped form — must store + hash as Postgres's canonical
          // inet text or the verifier can never reproduce the bytes.
          ip: "2001:DB8::00:ff1",
          userAgent: "audit-spec/1.0",
        }),
      );
      const [row] = await rowsFor(tenantB);
      expect(row!.requestId).toBe("req-spec-1");
      expect(row!.ip).toBe("2001:db8::ff1");
      expect(row!.userAgent).toBe("audit-spec/1.0");
      expect((await audit.verifyFor(tenantB)).ok).toBe(true);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "redaction: sensitive keys land as the marker — the secret never exists in the row",
    async () => {
      const SECRET = "$argon2id$v=19$the-real-hash-material";
      await audit.recordFor(
        tenantB,
        entry({
          action: "spec.redaction",
          changedFields: ["passwordHash", "totpSecret", "note"],
          newValues: {
            passwordHash: SECRET,
            totpSecret: "JBSWY3DPEHPK3PXP",
            refreshTokenHash: "deadbeefcafe",
            note: "kept-plain",
          },
        }),
      );
      const rows = await rowsFor(tenantB);
      const row = rows.find((r) => r.action === "spec.redaction")!;
      const stored = row.newValues as Record<string, unknown>;
      expect(stored.passwordHash).toBe(REDACTED);
      expect(stored.totpSecret).toBe(REDACTED);
      expect(stored.refreshTokenHash).toBe(REDACTED);
      expect(stored.note).toBe("kept-plain");
      // The serialized row cannot contain the secret bytes anywhere —
      // not the value, not a digest of it.
      const wire = JSON.stringify(row);
      expect(wire).not.toContain(SECRET);
      expect(wire).not.toContain("JBSWY3DPEHPK3PXP");
      expect(wire).not.toContain("deadbeefcafe");
      // changed_fields is stored sorted (canonical, deterministic).
      expect(row.changedFields).toEqual(["note", "passwordHash", "totpSecret"]);
      expect((await audit.verifyFor(tenantB)).ok).toBe(true);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "a real wired write lands an audited row — updateSecurityPolicy carries its entry",
    async () => {
      const user = await run(tenantB, () =>
        repo.createUser({
          email: "audit-spec@example.invalid",
          normalizedEmail: "audit-spec@example.invalid",
          platformUserId: randomUUID(),
          displayName: "Audit Spec",
          status: "active",
        }),
      );
      await run(tenantB, async () => {
        if ((await repo.getSecurityPolicy()) === undefined) {
          await repo.createSecurityPolicy({ createdBy: user.id });
        }
      });
      const policy = await run(tenantB, () =>
        repo.updateSecurityPolicy(
          { requireMfa: true },
          {
            action: "tenant.security-policy.update",
            actorId: user.id,
            actorType: "user",
            entityType: "securityPolicy",
            changedFields: ["requireMfa", "secretHash"],
            newValues: { requireMfa: true, secretHash: "deadbeefcafe" },
            requestId: "req-policy",
          },
        ),
      );
      const rows = await rowsFor(tenantB);
      const auditRow = rows.find(
        (r) =>
          r.action === "tenant.security-policy.update" &&
          r.entityId === policy!.id,
      );
      expect(auditRow).toBeDefined();
      expect(auditRow!.actorId).toBe(user.id);
      expect((auditRow!.newValues as Record<string, unknown>).secretHash).toBe(
        REDACTED,
      );
      expect((await audit.verifyFor(tenantB)).ok).toBe(true);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "grant posture: app_runtime cannot UPDATE or DELETE chain rows (42501)",
    async () => {
      const [row] = await rowsFor(tenantB);
      expect(row).toBeDefined();
      const updateError = await executor
        .withTenant(tenantB, (tx) =>
          attemptAuditRowUpdate(tx, row!.id, { x: 1 }),
        )
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(pgCode(updateError)).toBe("42501");
      const deleteError = await executor
        .withTenant(tenantB, (tx) => attemptAuditRowDelete(tx, row!.id))
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(pgCode(deleteError)).toBe("42501");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "fork backstop: a seq-collision insert is a constraint violation, not a split chain",
    async () => {
      // Seed a legitimate row first so the collision is a real fork
      // attempt, not a genesis insert.
      await audit.recordFor(tenantFork, entry({ action: "spec.fork.base" }));
      const head = (await rowsFor(tenantFork)).at(-1);
      const error = await executor
        .withTenant(tenantFork, async (tx) => {
          await insertAuditLog(tx, tenantFork, {
            id: randomUUID(),
            seq: head === undefined ? 1 : head.seq, // collide on purpose
            actorId: null,
            actorType: "system_job",
            action: "spec.forged",
            entityType: null,
            entityId: null,
            timestamp: new Date(),
            changedFields: null,
            previousValues: null,
            newValues: null,
            requestId: null,
            ip: null,
            userAgent: null,
            prevHash: null,
            hash: "0".repeat(64),
          });
        })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(head).toBeDefined();
      // A collision on an occupied seq is 23505 — the structural
      // backstop for a writer that skipped the advisory lock.
      expect(pgCode(error)).toBe("23505");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "tamper detection: a forged append is flagged at exactly that row",
    async () => {
      // The ONLY mutation primitive app_runtime holds is INSERT — so
      // the tamper a runtime-level attacker can actually reach is a
      // forged row. Each divergence class the verifier owns gets one.
      const genesis = await audit.recordFor(
        tenantTamper,
        entry({ action: "spec.tamper.base" }),
      );

      // (a) wrong hash — the out-of-band-edit signature: stored hash ≠
      //     recomputed canonical hash.
      const forgedHash = await executor.withTenant(tenantTamper, (tx) =>
        insertAuditLog(tx, tenantTamper, {
          id: randomUUID(),
          seq: genesis.seq + 1,
          actorId: null,
          actorType: "system_job",
          action: "spec.tampered",
          entityType: null,
          entityId: null,
          timestamp: new Date(),
          changedFields: null,
          previousValues: null,
          newValues: { tampered: true },
          requestId: null,
          ip: null,
          userAgent: null,
          prevHash: genesis.hash,
          hash: "f".repeat(64), // not the canonical hash of these fields
        }),
      );
      const r1 = await audit.verifyFor(tenantTamper);
      expect(r1.ok).toBe(false);
      expect(r1.divergence?.reason).toMatch(/hash/);
      expect(r1.divergence?.id).toBe(forgedHash.id);

      // (b) wrong prev_hash — a relinked tail.
      await executor.withTenant(tenantTamper, (tx) =>
        insertAuditLog(tx, tenantTamper, {
          id: randomUUID(),
          seq: forgedHash.seq + 1,
          actorId: null,
          actorType: "system_job",
          action: "spec.relinked",
          entityType: null,
          entityId: null,
          timestamp: new Date(),
          changedFields: null,
          previousValues: null,
          newValues: null,
          requestId: null,
          ip: null,
          userAgent: null,
          prevHash: "0".repeat(64), // does not match the stored predecessor
          hash: "e".repeat(64),
        }),
      );
      const r2 = await audit.verifyFor(tenantTamper);
      expect(r2.ok).toBe(false);
      // The FIRST divergence wins — the forged-hash row at seq 2 is
      // still the earliest break; a chain is only as trustworthy as its
      // earliest crack.
      expect(r2.divergence?.seq).toBe(2);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "chains are tenant-scoped: one tenant's append never links into another's",
    async () => {
      await audit.recordFor(tenantA, entry({ action: "spec.scope-a" }));
      const freshTenant = randomUUID();
      await run(freshTenant, () => seedActorPrincipalFixtures(repo));
      const genesis = await audit.recordFor(
        freshTenant,
        entry({ action: "spec.scope-b" }),
      );
      expect(genesis.seq).toBe(1);
      expect(genesis.prevHash).toBeNull();
      expect((await audit.verifyFor(freshTenant)).ok).toBe(true);
      // tenantA's chain is untouched.
      const a = await audit.verifyFor(tenantA);
      expect(a.ok).toBe(true);
    },
    TEST_TIMEOUT,
  );
});
