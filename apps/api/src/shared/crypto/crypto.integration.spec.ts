import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  getTenantSetting,
  listAuditLogs,
  upsertTenantSetting,
} from "@myofficehrm/db-business";
import type { TenantId } from "@myofficehrm/types";

import { AuditWriter, type AuditEntryInput } from "../audit/audit-writer.js";
import { REDACTED } from "../audit/redact.js";
import { AuthRepository } from "../auth/auth.repository.js";
import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import { specTenantDirectory } from "../jobs/spec-tenant-directory.js";
import { deleteTenantFixtureRows } from "../testing/owner-fixture-teardown.js";
import { seedActorPrincipalFixtures } from "../testing/principal-fixtures.js";
import { EnvKmsProvider, parseKmsMasterKey } from "./env-kms.provider.js";
import { DekNotFoundError, FieldCipherError } from "./errors.js";
import { InMemoryTenantKeyStore } from "./tenant-key-store.js";
import { TenantDekService } from "./tenant-dek.service.js";

/**
 * The business-side DEK proofs (P2-T4, adr/0007 cond 10 + spec `08` §4):
 * the security assertions that need REAL business rows — A↛B isolation
 * on a real `tenant_settings` row (`bank_accounts.account_number` field
 * envelope), crypto-shred against ciphertext that outlives
 * its key, and P1-T7 audit redaction proven against real `dek1.`
 * ciphertext, not a stand-in string.
 *
 * The crypto path is real end-to-end (`EnvKmsProvider` over a pinned
 * `KMS_MASTER_KEY`); only the wrapped-DEK persistence is the in-memory
 * store — `catalog/crypto/crypto.integration.spec.ts` proves the same
 * semantics on real `catalog.tenant_deks` rows (the spec cannot sit
 * here: shared/ can never import catalog/).
 *
 * DB-gated: needs BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL against a
 * bootstrapped, migrated database (CI `integration` provides both).
 */

const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const FIELD = "bank_accounts.account_number" as const;
const SECRET_B32 = "GB29NWBK60161331926819";
/** A real business row holds the envelope at rest (adr/0008 moved the
 *  TOTP seed to the platform DEK — catalog/crypto covers `pdek1.`). */
const AT_REST_KEY = "spec.dek.at-rest";

async function storeAtRest(tenantId: string, ciphertext: string) {
  await executor.withTenant(tenantId, (tx) =>
    upsertTenantSetting(tx, tenantId, AT_REST_KEY, { ciphertext }),
  );
}

async function readAtRest(tenantId: string): Promise<string | undefined> {
  const row = await executor.withTenant(tenantId, (tx) =>
    getTenantSetting(tx, AT_REST_KEY),
  );
  return (row?.value as { ciphertext?: string } | undefined)?.ciphertext;
}

const tenantA = randomUUID();
const tenantB = randomUUID();
const tenantC = randomUUID();

const directoryModule = specTenantDirectory([
  {
    id: tenantA as TenantId,
    slug: "spec-crypto-a",
    name: "spec-crypto-a",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
  {
    id: tenantB as TenantId,
    slug: "spec-crypto-b",
    name: "spec-crypto-b",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
  {
    id: tenantC as TenantId,
    slug: "spec-crypto-c",
    name: "spec-crypto-c",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let executor: TenantExecutor;
let dek: TenantDekService;
let repo: AuthRepository;
let audit: AuditWriter;

async function boot(): Promise<INestApplicationContext> {
  const [{ SharedModule }] = await Promise.all([import("../shared.module.js")]);
  // Global like the prod CryptoModule — the suite can't reach
  // catalog/'s CryptoModule (the element matrix); the in-memory key
  // store over the real env KEK satisfies SharedModule's DEK
  // consumers (SensitiveRepository injects TenantDekService at
  // index [2] — a root-scope provider is invisible to it).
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
  class TestCryptoModule {}
  const ctx = await NestFactory.createApplicationContext(TestCryptoModule, {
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

beforeAll(async () => {
  if (!DB) return;
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await boot();
  context = app.get(TenantContext);
  executor = app.get(TENANT_EXECUTOR);
  dek = app.get(TenantDekService);
  repo = app.get(AuthRepository);
  audit = app.get(AuditWriter);
  for (const tenantId of [tenantA, tenantB, tenantC]) {
    await run(tenantId, () => seedActorPrincipalFixtures(repo));
  }
});

afterAll(async () => {
  await deleteTenantFixtureRows([tenantA, tenantB, tenantC]);
  await app?.close();
});

describe("P2-T4 — DEK envelope encryption on real business rows", () => {
  envIt(
    "A↛B isolation on real rows: B's stored ciphertext is unreadable to A's DEK",
    async () => {
      const ctB = await dek.encryptField({
        tenantId: tenantB,
        field: FIELD,
        plaintext: SECRET_B32,
      });
      await storeAtRest(tenantB, ctB);

      // The row at rest is the envelope — never the plaintext.
      const stored = await readAtRest(tenantB);
      expect(stored).toBe(ctB);
      expect(stored!.startsWith("dek1.")).toBe(true);
      expect(stored).not.toContain(SECRET_B32);

      // B reads its own ciphertext.
      await expect(
        dek.decryptField({ tenantId: tenantB, field: FIELD, ciphertext: ctB }),
      ).resolves.toBe(SECRET_B32);

      // A has no DEK → no key material exists that could open it.
      await expect(
        dek.decryptField({
          tenantId: tenantA,
          field: FIELD,
          ciphertext: ctB,
        }),
      ).rejects.toBeInstanceOf(DekNotFoundError);
      // A provisions its own DEK → still cannot open B's envelope —
      // per-tenant keys, asserted on real material (08 §4 key-isolation).
      await dek.ensureDek(tenantA);
      await expect(
        dek.decryptField({
          tenantId: tenantA,
          field: FIELD,
          ciphertext: ctB,
        }),
      ).rejects.toBeInstanceOf(FieldCipherError);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "crypto-shred: the stored ciphertext outlives its key and is unrecoverable",
    async () => {
      const ctC = await dek.encryptField({
        tenantId: tenantC,
        field: FIELD,
        plaintext: SECRET_B32,
      });
      await storeAtRest(tenantC, ctC);

      expect(await dek.shred(tenantC)).toBe(1);

      // The row still holds the envelope — the key that opened it is
      // gone (cond 12 erasure primitive: ciphertext persists, key dies).
      expect(await readAtRest(tenantC)).toBe(ctC);
      await expect(
        dek.decryptField({ tenantId: tenantC, field: FIELD, ciphertext: ctC }),
      ).rejects.toBeInstanceOf(DekNotFoundError);

      // A re-provisioned DEK is NEW material — the dead envelope stays dead.
      await dek.ensureDek(tenantC);
      await expect(
        dek.decryptField({ tenantId: tenantC, field: FIELD, ciphertext: ctC }),
      ).rejects.toBeInstanceOf(FieldCipherError);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "redaction: real dek1. ciphertext never lands in an audit row — only the marker",
    async () => {
      const ct = await dek.encryptField({
        tenantId: tenantA,
        field: FIELD,
        plaintext: SECRET_B32,
      });
      const ct2 = await dek.encryptField({
        tenantId: tenantA,
        field: "bank_accounts.account_number",
        plaintext: "0112345678",
      });

      const input: AuditEntryInput = {
        action: "spec.dek.redaction",
        actorType: "system_job",
        entityType: "user",
        changedFields: ["totpSecret", "accountNumber", "note"],
        newValues: {
          totpSecret: ct,
          accountNumber: ct2,
          note: "kept-plain",
        },
      };
      await audit.recordFor(tenantA, input);

      const rows = await executor.withTenant(tenantA, (tx) =>
        listAuditLogs(tx),
      );
      const row = rows.find((r) => r.action === "spec.dek.redaction")!;
      const stored = row.newValues as Record<string, unknown>;
      expect(stored.totpSecret).toBe(REDACTED);
      expect(stored.accountNumber).toBe(REDACTED);
      expect(stored.note).toBe("kept-plain");
      // Neither envelope's bytes appear anywhere in the stored row.
      const wire = JSON.stringify(row);
      expect(wire).not.toContain(ct);
      expect(wire).not.toContain(ct2);
      expect(wire).not.toContain(SECRET_B32);
      expect((await audit.verifyFor(tenantA)).ok).toBe(true);
    },
    TEST_TIMEOUT,
  );
});
