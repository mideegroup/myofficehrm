import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createPlatformExecutor,
  deleteProvisioningFixtureRows,
  insertTenant,
  insertTenantDek,
  type PlatformExecutor,
} from "@myofficehrm/db-catalog";
import { KmsCryptoError, type KMSProvider } from "@myofficehrm/sdk";

import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import {
  DekNotFoundError,
  FieldCipherError,
} from "../../shared/crypto/errors.js";
import { KMS_PROVIDER } from "../../shared/crypto/kms.provider.js";
import {
  dekWrapContext,
  TENANT_KEY_STORE,
  type TenantKeyStore,
} from "../../shared/crypto/tenant-key-store.js";
import {
  DEK_PURPOSE_FIELDS,
  TenantDekService,
} from "../../shared/crypto/tenant-dek.service.js";
import { getRuntimePool } from "../../shared/db/runtime-pool.js";
import { CatalogTenantKeyStore } from "./catalog-tenant-key-store.js";
import { CryptoModule } from "./crypto.module.js";

/**
 * The catalog-side DEK proofs (P2-T4, adr/0007 cond 10): everything that
 * needs the REAL `catalog.tenant_deks` store — wrapped-DEK persistence,
 * the partial-unique claim under a concurrent storm, FK-cascade shred
 * on tenant delete, and the KEK-rotation sweep re-sealing live rows.
 *
 * This spec can sit here only because it IS a catalog file: the
 * platform executor + `CatalogTenantKeyStore` are catalog-resident by
 * construction, and catalog/ may reach both `@myofficehrm/db-catalog`
 * and the shared/ construction seams. The business-row + audit proofs
 * live in `shared/crypto/crypto.integration.spec.ts`.
 *
 * DB-gated: needs CATALOG_DATABASE_URL + BUSINESS_DATABASE_URL against a
 * bootstrapped, migrated database (CI `integration` provides both).
 */

const DB =
  !!process.env.CATALOG_DATABASE_URL && !!process.env.BUSINESS_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const KEK_HEX = "ab".repeat(32);
const ROTATED_KEK_HEX = "cd".repeat(32);
const FIELD = "bank_accounts.account_number" as const;

let app: INestApplicationContext;
let executor: PlatformExecutor;
let dek: TenantDekService;
let store: TenantKeyStore;
let kms: KMSProvider;
/** The KEK the booted provider actually holds — the ambient
 *  KMS_MASTER_KEY when set (CI supplies a random one), else the spec
 *  default. Rotation tests must retire THIS key, never the constant —
 *  a previous-key list holding a key the store never sealed under
 *  unwraps nothing (review N3). */
let activeKekHex: string;

const fixtureTenantIds: string[] = [];

async function fixtureTenant(): Promise<string> {
  const id = await executor.run((db) =>
    insertTenant(db, {
      slug: `dek-spec-${randomUUID()}`,
      name: "DEK spec fixture",
      status: "active",
    }),
  );
  fixtureTenantIds.push(id);
  return id;
}

beforeAll(async () => {
  if (!DB) return;
  process.env.KMS_MASTER_KEY ??= KEK_HEX;
  activeKekHex = process.env.KMS_MASTER_KEY;
  const [{ SharedModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
  ]);
  @Module({ imports: [SharedModule, CryptoModule] })
  class TestCryptoModule {}
  app = await NestFactory.createApplicationContext(TestCryptoModule, {
    logger: false,
  });
  await app.init();
  dek = app.get(TenantDekService);
  store = app.get(TENANT_KEY_STORE);
  kms = app.get(KMS_PROVIDER);
  executor = createPlatformExecutor(
    getRuntimePool(process.env.CATALOG_DATABASE_URL!),
  );
});

afterAll(async () => {
  if (executor !== undefined && fixtureTenantIds.length > 0) {
    // Tenant-row delete cascades tenant_deks — see the FK test below;
    // this teardown double-checks nothing leaks either way.
    await executor.run((db) =>
      deleteProvisioningFixtureRows(db, fixtureTenantIds),
    );
  }
  await app?.close();
});

describe("P2-T4 — per-tenant DEKs on real catalog.tenant_deks rows", () => {
  envIt(
    "the wrapped-DEK store: a real kek1. row, kek_id stamp, round-trip",
    async () => {
      const t = await fixtureTenant();
      await dek.ensureDek(t);
      const row = await store.findActive(t, DEK_PURPOSE_FIELDS);
      expect(row).toBeDefined();
      expect(row!.wrappedDek.startsWith("kek1.")).toBe(true);
      expect(row!.kekId).toBe(kms.keyId);
      expect(row!.status).toBe("active");

      const ct = await dek.encryptField({
        tenantId: t,
        field: FIELD,
        plaintext: "JBSWY3DPEHPK3PXP",
      });
      await expect(
        dek.decryptField({ tenantId: t, field: FIELD, ciphertext: ct }),
      ).resolves.toBe("JBSWY3DPEHPK3PXP");

      // The stored blob is NOT the DEK — unwrapping under a foreign
      // context fails (the AAD binds tenant+purpose into the seal).
      await expect(
        kms.unwrap(row!.wrappedDek, {
          purpose: DEK_PURPOSE_FIELDS,
          tenant: randomUUID(),
        }),
      ).rejects.toBeInstanceOf(KmsCryptoError);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "A↛B through the real store: distinct wrapped DEKs, B's ciphertext unopenable by A",
    async () => {
      const a = await fixtureTenant();
      const b = await fixtureTenant();
      const ctB = await dek.encryptField({
        tenantId: b,
        field: FIELD,
        plaintext: "tenant-b-secret",
      });
      await dek.ensureDek(a);
      const [rowA, rowB] = await Promise.all([
        store.findActive(a, DEK_PURPOSE_FIELDS),
        store.findActive(b, DEK_PURPOSE_FIELDS),
      ]);
      expect(rowA).toBeDefined();
      expect(rowB).toBeDefined();
      expect(rowA!.wrappedDek).not.toBe(rowB!.wrappedDek);
      // The unwrapped DEKs differ — the envelopes prove it: A's key
      // set cannot open a single byte of B's ciphertext.
      await expect(
        dek.decryptField({ tenantId: a, field: FIELD, ciphertext: ctB }),
      ).rejects.toBeInstanceOf(FieldCipherError);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "claim race: a concurrent ensure-storm lands exactly one active row",
    async () => {
      const t = await fixtureTenant();
      await Promise.all(Array.from({ length: 8 }, () => dek.ensureDek(t)));
      const rows = await store.listDecryptable(t, DEK_PURPOSE_FIELDS);
      expect(rows.filter((r) => r.status === "active")).toHaveLength(1);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "crypto-shred: DELETE the tenant's DEK rows → ciphertext unrecoverable (cond 12 primitive)",
    async () => {
      const t = await fixtureTenant();
      const ct = await dek.encryptField({
        tenantId: t,
        field: FIELD,
        plaintext: "erased-forever",
      });
      expect(await dek.shred(t)).toBe(1);
      expect(await store.findActive(t, DEK_PURPOSE_FIELDS)).toBeUndefined();
      expect(await store.listDecryptable(t, DEK_PURPOSE_FIELDS)).toHaveLength(
        0,
      );
      await expect(
        dek.decryptField({ tenantId: t, field: FIELD, ciphertext: ct }),
      ).rejects.toBeInstanceOf(DekNotFoundError);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "FK cascade: deleting the tenant row shreds its DEKs by construction",
    async () => {
      const t = await fixtureTenant();
      const ct = await dek.encryptField({
        tenantId: t,
        field: FIELD,
        plaintext: "cascade-erased",
      });
      await executor.run((db) => deleteProvisioningFixtureRows(db, [t]));
      await expect(
        dek.decryptField({ tenantId: t, field: FIELD, ciphertext: ct }),
      ).rejects.toBeInstanceOf(DekNotFoundError);
      // Insert-without-tenant must fail too — the FK is real.
      await expect(
        executor.run((db) =>
          insertTenantDek(db, {
            tenantId: randomUUID(),
            purpose: DEK_PURPOSE_FIELDS,
            wrappedDek: "kek1.x.y.z",
            kekId: "spec",
          }),
        ),
      ).rejects.toThrow();
    },
    TEST_TIMEOUT,
  );

  envIt(
    "KEK rotation: rewrapStaleDeks re-seals live rows under the new KEK, ciphertext survives",
    async () => {
      const t = await fixtureTenant();
      const ct = await dek.encryptField({
        tenantId: t,
        field: FIELD,
        plaintext: "survives-kek-rotation",
      });
      const before = (await store.findActive(t, DEK_PURPOSE_FIELDS))!;
      expect(before.kekId).toBe(kms.keyId);

      // Simulate the post-rotation process: new master key, old retired
      // to the previous-key list — a second service over the SAME store.
      const rotatedKms = new EnvKmsProvider(
        parseKmsMasterKey(ROTATED_KEK_HEX),
        [parseKmsMasterKey(activeKekHex)],
      );
      const rotatedService = new TenantDekService(
        new CatalogTenantKeyStore(executor),
        rotatedKms,
      );
      // The sweep is catalog-global by design — snapshot every row it
      // can touch and restore them afterwards so a reused test DB isn't
      // left half-rotated by this spec.
      const staleBefore = await store.listForRewrap(rotatedKms.keyId);
      try {
        expect(await rotatedService.rewrapStaleDeks()).toBeGreaterThanOrEqual(
          1,
        );
        expect(await rotatedService.rewrapStaleDeks()).toBe(0);

        const after = (await store.findActive(t, DEK_PURPOSE_FIELDS))!;
        expect(after.kekId).toBe(rotatedKms.keyId);
        // The blob is re-sealed — a provider holding ONLY the old KEK
        // cannot unwrap it.
        const oldOnly = new EnvKmsProvider(parseKmsMasterKey(activeKekHex));
        await expect(
          oldOnly.unwrap(
            after.wrappedDek,
            dekWrapContext(t, DEK_PURPOSE_FIELDS),
          ),
        ).rejects.toBeInstanceOf(KmsCryptoError);
        // The field ciphertext is untouched — the DEK never changed.
        await expect(
          rotatedService.decryptField({
            tenantId: t,
            field: FIELD,
            ciphertext: ct,
          }),
        ).resolves.toBe("survives-kek-rotation");
      } finally {
        // Restore the snapshot verbatim — wrappedDek + kekId AND the
        // original rotatedAt stamp (updateWrap re-stamps by default, so
        // restore passes the snapshotted value explicitly, incl. null).
        for (const row of staleBefore) {
          await store.updateWrap(row.id, {
            wrappedDek: row.wrappedDek,
            kekId: row.kekId,
            rotatedAt: row.rotatedAt,
          });
        }
      }
    },
    TEST_TIMEOUT,
  );
});
