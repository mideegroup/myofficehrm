import { describe, expect, it } from "vitest";

import { KmsCryptoError, KmsUnavailableError } from "@myofficehrm/sdk";

import {
  EnvKmsProvider,
  parseKmsMasterKey,
  UnconfiguredKmsProvider,
} from "./env-kms.provider.js";
import { DekNotFoundError, FieldCipherError } from "./errors.js";
import { dekWrapContext, InMemoryTenantKeyStore } from "./tenant-key-store.js";
import { TenantDekService } from "./tenant-dek.service.js";

/**
 * The DEK lifecycle over the in-memory store — no DB. The REAL crypto
 * path runs end-to-end here (env KEK → wrapped DEK → `dek1.` field
 * envelopes); the DB-gated integration spec in `catalog/crypto` proves
 * the same semantics on real rows. Tenant ids are plain strings — the
 * service layer never validates the uuid shape.
 */

const FIELD = "bank_accounts.account_number" as const;
const KEK_HEX = "aa".repeat(32);
const OTHER_KEK_HEX = "bb".repeat(32);

function rig(masterKeyHex = KEK_HEX) {
  const store = new InMemoryTenantKeyStore();
  const kms = new EnvKmsProvider(parseKmsMasterKey(masterKeyHex));
  const service = new TenantDekService(store, kms);
  return { store, kms, service };
}

describe("EnvKmsProvider", () => {
  it("wrap/unwrap round-trips under the same context", async () => {
    const kms = new EnvKmsProvider(parseKmsMasterKey(KEK_HEX));
    const ctx = { purpose: "fields", tenant: "t-1" };
    const wrapped = await kms.wrap(new Uint8Array(32).fill(7), ctx);
    expect(wrapped.startsWith("kek1.")).toBe(true);
    const opened = await kms.unwrap(wrapped, ctx);
    expect(Buffer.from(opened)).toEqual(Buffer.alloc(32, 7));
  });

  it("rejects unwrap under a different context — the AAD binds", async () => {
    const kms = new EnvKmsProvider(parseKmsMasterKey(KEK_HEX));
    const wrapped = await kms.wrap(new Uint8Array(32).fill(7), {
      purpose: "fields",
      tenant: "t-1",
    });
    await expect(
      kms.unwrap(wrapped, { purpose: "fields", tenant: "t-2" }),
    ).rejects.toBeInstanceOf(KmsCryptoError);
    await expect(
      kms.unwrap(wrapped, { purpose: "other", tenant: "t-1" }),
    ).rejects.toBeInstanceOf(KmsCryptoError);
  });

  it("rejects a different KEK and a tampered blob", async () => {
    const ctx = { tenant: "t-1" };
    const a = new EnvKmsProvider(parseKmsMasterKey(KEK_HEX));
    const b = new EnvKmsProvider(parseKmsMasterKey(OTHER_KEK_HEX));
    const wrapped = await a.wrap(new Uint8Array(32).fill(1), ctx);
    await expect(b.unwrap(wrapped, ctx)).rejects.toBeInstanceOf(KmsCryptoError);
    const tampered = `${wrapped.slice(0, -4)}AAAA`;
    await expect(a.unwrap(tampered, ctx)).rejects.toBeInstanceOf(
      KmsCryptoError,
    );
  });

  it("keyId fingerprints the CURRENT key — same key, same id; different key, different id", async () => {
    const a = new EnvKmsProvider(parseKmsMasterKey(KEK_HEX));
    const a2 = new EnvKmsProvider(parseKmsMasterKey(KEK_HEX));
    const b = new EnvKmsProvider(parseKmsMasterKey(OTHER_KEK_HEX));
    expect(a.keyId).toBe(a2.keyId);
    expect(a.keyId).not.toBe(b.keyId);
    expect(a.keyId.startsWith("env:")).toBe(true);
  });

  it("unwrap falls back to previous KEKs — the rotation read path", async () => {
    const old = new EnvKmsProvider(parseKmsMasterKey(KEK_HEX));
    const rotated = new EnvKmsProvider(parseKmsMasterKey(OTHER_KEK_HEX), [
      parseKmsMasterKey(KEK_HEX),
    ]);
    const ctx = { tenant: "t-9" };
    const wrapped = await old.wrap(new Uint8Array(32).fill(3), ctx);
    const dek = await rotated.unwrap(wrapped, ctx);
    expect(Buffer.from(dek)).toEqual(Buffer.alloc(32, 3));
    // rewrap re-seals under the CURRENT key — the old-only provider can
    // no longer open it.
    const resealed = await rotated.rewrap(wrapped, ctx);
    await expect(old.unwrap(resealed, ctx)).rejects.toBeInstanceOf(
      KmsCryptoError,
    );
    expect(Buffer.from(await rotated.unwrap(resealed, ctx))).toEqual(
      Buffer.alloc(32, 3),
    );
  });
});

describe("parseKmsMasterKey", () => {
  it("accepts 64-hex and base64-of-32-bytes, rejects everything else", () => {
    expect(parseKmsMasterKey(KEK_HEX)).toHaveLength(32);
    expect(parseKmsMasterKey(Buffer.alloc(32, 9).toString("base64"))).toEqual(
      Buffer.alloc(32, 9),
    );
    expect(() => parseKmsMasterKey("short")).toThrow(KmsUnavailableError);
    expect(() => parseKmsMasterKey("zz".repeat(32))).toThrow(
      KmsUnavailableError,
    );
  });
});

describe("TenantDekService — DEK lifecycle", () => {
  it("encrypt/decrypt round-trips a field under the tenant DEK", async () => {
    const { service } = rig();
    const ct = await service.encryptField({
      tenantId: "t-a",
      field: FIELD,
      plaintext: "JBSWY3DPEHPK3PXP",
    });
    expect(ct.startsWith("dek1.")).toBe(true);
    expect(ct).not.toContain("JBSWY3DPEHPK3PXP");
    await expect(
      service.decryptField({ tenantId: "t-a", field: FIELD, ciphertext: ct }),
    ).resolves.toBe("JBSWY3DPEHPK3PXP");
  });

  it("empty plaintext round-trips — the field contract accepts zero-length values", async () => {
    const { service } = rig();
    const ct = await service.encryptField({
      tenantId: "t-a",
      field: FIELD,
      plaintext: "",
    });
    expect(ct.startsWith("dek1.")).toBe(true);
    await expect(
      service.decryptField({ tenantId: "t-a", field: FIELD, ciphertext: ct }),
    ).resolves.toBe("");
  });

  it("fresh IV per seal — identical plaintext never repeats ciphertext", async () => {
    const { service } = rig();
    const a = await service.encryptField({
      tenantId: "t-a",
      field: FIELD,
      plaintext: "same",
    });
    const b = await service.encryptField({
      tenantId: "t-a",
      field: FIELD,
      plaintext: "same",
    });
    expect(a).not.toBe(b);
  });

  it("ensureDek is idempotent and race-safe — one active row after a concurrent storm", async () => {
    const { service, store } = rig();
    await Promise.all(
      Array.from({ length: 8 }, () => service.ensureDek("t-a")),
    );
    const rows = await store.listDecryptable("t-a", "fields");
    expect(rows.filter((r) => r.status === "active")).toHaveLength(1);
  });

  it("A↛B isolation — tenant A's DEK cannot open tenant B's ciphertext", async () => {
    const { service } = rig();
    const ctB = await service.encryptField({
      tenantId: "t-b",
      field: FIELD,
      plaintext: "secret-of-b",
    });
    await expect(
      service.decryptField({
        tenantId: "t-a",
        field: FIELD,
        ciphertext: ctB,
      }),
    ).rejects.toBeInstanceOf(DekNotFoundError);
    // …and even with a DEK of its own, A cannot open B's envelope.
    await service.ensureDek("t-a");
    await expect(
      service.decryptField({
        tenantId: "t-a",
        field: FIELD,
        ciphertext: ctB,
      }),
    ).rejects.toBeInstanceOf(FieldCipherError);
  });

  it("field binding — a ciphertext opened under the wrong field fails", async () => {
    const { service } = rig();
    const ct = await service.encryptField({
      tenantId: "t-a",
      field: FIELD,
      plaintext: "bound",
    });
    await expect(
      service.decryptField({
        tenantId: "t-a",
        field: "tax_identifiers.value",
        ciphertext: ct,
      }),
    ).rejects.toBeInstanceOf(FieldCipherError);
  });

  it("tamper — a flipped ciphertext byte fails authentication", async () => {
    const { service } = rig();
    const ct = await service.encryptField({
      tenantId: "t-a",
      field: FIELD,
      plaintext: "integrity",
    });
    const tampered = `${ct.slice(0, -6)}AAAAAA`;
    await expect(
      service.decryptField({
        tenantId: "t-a",
        field: FIELD,
        ciphertext: tampered,
      }),
    ).rejects.toBeInstanceOf(FieldCipherError);
  });

  it("crypto-shred — ciphertext is dead after shred; a re-provisioned DEK cannot open it", async () => {
    const { service } = rig();
    const ct = await service.encryptField({
      tenantId: "t-a",
      field: FIELD,
      plaintext: "erased",
    });
    expect(await service.shred("t-a")).toBe(1);
    await expect(
      service.decryptField({ tenantId: "t-a", field: FIELD, ciphertext: ct }),
    ).rejects.toBeInstanceOf(DekNotFoundError);
    // New DEK → new material: the OLD ciphertext stays unrecoverable.
    await service.ensureDek("t-a");
    await expect(
      service.decryptField({ tenantId: "t-a", field: FIELD, ciphertext: ct }),
    ).rejects.toBeInstanceOf(FieldCipherError);
  });

  it("decrypt never conjures a DEK — encrypt does", async () => {
    const { service, store } = rig();
    await expect(
      service.decryptField({
        tenantId: "t-a",
        field: FIELD,
        ciphertext: "dek1.aaaa.bbbb.cccc",
      }),
    ).rejects.toBeInstanceOf(DekNotFoundError);
    expect(await store.listDecryptable("t-a", "fields")).toHaveLength(0);
  });

  it("unavailable KEK fails closed — encrypt throws KmsUnavailableError", async () => {
    const store = new InMemoryTenantKeyStore();
    const service = new TenantDekService(store, new UnconfiguredKmsProvider());
    await expect(
      service.encryptField({
        tenantId: "t-a",
        field: FIELD,
        plaintext: "x",
      }),
    ).rejects.toBeInstanceOf(KmsUnavailableError);
  });

  it("KEK rotation — rewrapStaleDeks re-seals rows under the new KEK", async () => {
    // Phase 1: rows wrapped under the OLD kek.
    const oldKms = new EnvKmsProvider(parseKmsMasterKey(KEK_HEX));
    const store = new InMemoryTenantKeyStore();
    const before = new TenantDekService(store, oldKms);
    const ct = await before.encryptField({
      tenantId: "t-a",
      field: FIELD,
      plaintext: "survives-rotation",
    });

    // Phase 2: post-rotation boot — new KEK, old KEK retired to previous.
    const newKms = new EnvKmsProvider(parseKmsMasterKey(OTHER_KEK_HEX), [
      parseKmsMasterKey(KEK_HEX),
    ]);
    const after = new TenantDekService(store, newKms);
    expect(await after.rewrapStaleDeks()).toBe(1);
    expect(await after.rewrapStaleDeks()).toBe(0); // idempotent

    // The ciphertext still opens (the DEK itself never changed)…
    await expect(
      after.decryptField({ tenantId: "t-a", field: FIELD, ciphertext: ct }),
    ).resolves.toBe("survives-rotation");
    // …and the row's blob is now sealed under the new key: a provider
    // holding ONLY the old KEK cannot unwrap it anymore.
    const row = await store.findActive("t-a", "fields");
    expect(row!.kekId).toBe(newKms.keyId);
    await expect(
      oldKms.unwrap(row!.wrappedDek, {
        purpose: "fields",
        tenant: "t-a",
      }),
    ).rejects.toBeInstanceOf(KmsCryptoError);
  });

  it("KEK rotation — rewrapStaleDeks also re-seals RETIRED stragglers", async () => {
    const store = new InMemoryTenantKeyStore();
    const oldKms = new EnvKmsProvider(parseKmsMasterKey(KEK_HEX));
    const before = new TenantDekService(store, oldKms);
    await before.ensureDek("t-a");
    // A retired straggler sealed under the same OLD kek — it still
    // protects ciphertext, so the worklist must cover it.
    const retiredWrapped = await oldKms.wrap(
      new Uint8Array(32).fill(9),
      dekWrapContext("t-a", "fields"),
    );
    const retired = await store.insert({
      tenantId: "t-a",
      purpose: "fields",
      wrappedDek: retiredWrapped,
      kekId: oldKms.keyId,
      status: "retired",
    });
    const newKms = new EnvKmsProvider(parseKmsMasterKey(OTHER_KEK_HEX), [
      parseKmsMasterKey(KEK_HEX),
    ]);
    const after = new TenantDekService(store, newKms);
    expect(await after.rewrapStaleDeks()).toBe(2);
    const rows = await store.listDecryptable("t-a", "fields");
    const resealed = rows.find((r) => r.id === retired!.id)!;
    expect(resealed.kekId).toBe(newKms.keyId);
    // Old-KEK-only provider can no longer unwrap the retired row either.
    await expect(
      oldKms.unwrap(resealed.wrappedDek, dekWrapContext("t-a", "fields")),
    ).rejects.toBeInstanceOf(KmsCryptoError);
  });
});
