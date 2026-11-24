import { describe, expect, it } from "vitest";

import {
  canonicalJson,
  computeAuditHash,
  normalizeUuid,
  toIsoMs,
  toJsonValue,
  type AuditEnvelope,
} from "./canonical.js";
import { REDACTED, redactAuditValues } from "./redact.js";
import { verifyChain, type AuditChainRow } from "./verify.js";

/**
 * The canonical-hash + redaction contract suite (P1-T7) — pure
 * functions, no DB gate: these run everywhere and pin the byte-level
 * contract an independent verifier must reproduce.
 */
const TENANT = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const ROW_ID = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";
const ACTOR = "cccccccc-3333-4333-8333-cccccccccccc";

function envelope(over: Partial<AuditEnvelope> = {}): AuditEnvelope {
  return {
    v: 1,
    chain: "business.audit_logs",
    id: ROW_ID,
    tenantId: TENANT,
    seq: 1,
    actorId: ACTOR,
    actorType: "user",
    action: "user.password.change",
    entityType: "user",
    entityId: ACTOR,
    timestamp: "2026-11-24T03:00:00.000Z",
    changedFields: ["lastPasswordChangeAt", "passwordHash"],
    previousValues: { passwordHash: REDACTED },
    newValues: { passwordHash: REDACTED },
    requestId: "req-1",
    ip: "203.0.113.7",
    userAgent: "spec/1.0",
    prevHash: null,
    ...over,
  };
}

function rowFrom(env: AuditEnvelope): AuditChainRow {
  return {
    tenantId: env.tenantId,
    id: env.id,
    seq: env.seq,
    actorId: env.actorId,
    actorType: env.actorType,
    action: env.action,
    entityType: env.entityType,
    entityId: env.entityId,
    timestamp: new Date(env.timestamp),
    changedFields: env.changedFields,
    previousValues: env.previousValues,
    newValues: env.newValues,
    requestId: env.requestId,
    ip: env.ip,
    userAgent: env.userAgent,
    prevHash: env.prevHash,
    hash: computeAuditHash(env),
  };
}

describe("canonicalJson", () => {
  it("sorts object keys recursively — key order never changes the bytes", () => {
    const a = canonicalJson({ b: 1, a: { d: 4, c: 3 } });
    const b = canonicalJson({ a: { c: 3, d: 4 }, b: 1 });
    expect(a).toBe(b);
    expect(a).toBe('{"a":{"c":3,"d":4},"b":1}');
  });

  it("preserves array order — order is data", () => {
    expect(canonicalJson(["b", "a"])).toBe('["b","a"]');
    expect(canonicalJson(["b", "a"])).not.toBe(canonicalJson(["a", "b"]));
  });

  it("round-trips through JSON.parse to identical bytes", () => {
    const payload = { z: [1, "x", { k: null }], a: true };
    expect(canonicalJson(JSON.parse(canonicalJson(payload)))).toBe(
      canonicalJson(payload),
    );
  });

  it("rejects non-JSON values loudly — a row that cannot be hashed canonically is never written", () => {
    expect(() => canonicalJson({ k: 1n })).toThrow(/not JSON-safe/);
    expect(() => canonicalJson(undefined)).toThrow(/not JSON-safe/);
  });
});

describe("computeAuditHash", () => {
  it("is deterministic and chain-bound — the two chains hash the same fields differently", () => {
    const hash = computeAuditHash(envelope());
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(computeAuditHash(envelope())).toBe(hash);
    // Same fields on the platform chain → different hash (a row can
    // never masquerade as a member of the other chain).
    expect(
      computeAuditHash(
        envelope({ chain: "catalog.platform_audit_logs", tenantId: null }),
      ),
    ).not.toBe(hash);
  });

  it("any field change changes the hash", () => {
    const base = computeAuditHash(envelope());
    expect(
      computeAuditHash(envelope({ action: "user.password.reset" })),
    ).not.toBe(base);
    expect(computeAuditHash(envelope({ seq: 2 }))).not.toBe(base);
    expect(computeAuditHash(envelope({ prevHash: "0".repeat(64) }))).not.toBe(
      base,
    );
  });
});

describe("redactAuditValues", () => {
  it("replaces credential keys at any depth — never the value, never a hash of it", () => {
    const secret = "$argon2id$v=19$super-secret-hash-material";
    const out = redactAuditValues({
      passwordHash: secret,
      nested: { totpSecret: "JBSWY3DPEHPK3PXP", refreshTokenHash: "deadbeef" },
      list: [{ tokenHash: "cafe" }],
      safe: "visible",
    }) as Record<string, unknown>;

    expect(out.passwordHash).toBe(REDACTED);
    const nested = out.nested as Record<string, unknown>;
    expect(nested.totpSecret).toBe(REDACTED);
    expect(nested.refreshTokenHash).toBe(REDACTED);
    const list = out.list as Record<string, unknown>[];
    expect(list[0]!.tokenHash).toBe(REDACTED);
    expect(out.safe).toBe("visible");
    // The secret material is GONE — not transformed (a hash oracle on a
    // low-entropy field is still a leak).
    expect(JSON.stringify(out)).not.toContain("super-secret");
    expect(JSON.stringify(out)).not.toContain("JBSWY3DPEHPK3PXP");
  });

  it("covers the encrypted field-group columns (spec 07 §4 / 03 §9)", () => {
    const out = redactAuditValues({
      accountNumber: "12345678",
      routingCode: "SCBL",
      taxIdentifier: "99-9999999",
      dateOfBirth: "1985-04-01",
      personalEmail: "person@example.invalid",
      credentials: { clientSecret: "x" },
      privateKey: "PEM",
      setupToken: "raw-token-value",
      newPassword: "Plaintext1!",
      nonSecretField: "kept",
      licenseTokenId: "a-jti-is-not-a-secret",
    }) as Record<string, unknown>;

    for (const k of [
      "accountNumber",
      "routingCode",
      "taxIdentifier",
      "dateOfBirth",
      "personalEmail",
      "credentials",
      "privateKey",
      "setupToken",
      "newPassword",
    ]) {
      expect(out[k], k).toBe(REDACTED);
    }
    expect(out.nonSecretField).toBe("kept");
    // A jti is a reference, not a credential — it stays visible so the
    // audit row can name WHICH license changed.
    expect(out.licenseTokenId).toBe("a-jti-is-not-a-secret");
  });

  it("catches credential names the exact list has never seen — the SUFFIX is the safety net", () => {
    // The point of suffix rules: the next credential column can't
    // slip through just because nobody pre-listed it. `fooSecret` is
    // deliberately a name nothing anywhere uses.
    const out = redactAuditValues({
      fooSecret: "never-listed-before",
      apiKey: "midee-raw-key",
      dek: "per-tenant-dek",
      passwordSalt: "$2b$salt-material",
      encryptionKey: "key-material",
      roleKey: "tenant-admin", // audit substance — bare *key stays
      permissionKey: "user:invite",
      key: "user:invite",
      plainField: "visible",
    }) as Record<string, unknown>;

    for (const k of [
      "fooSecret",
      "apiKey",
      "dek",
      "passwordSalt",
      "encryptionKey",
    ]) {
      expect(out[k], k).toBe(REDACTED);
    }
    // Bare `*key` is deliberately NOT a suffix — RBAC names are the
    // audit's substance, not secrets.
    expect(out.roleKey).toBe("tenant-admin");
    expect(out.permissionKey).toBe("user:invite");
    expect(out.key).toBe("user:invite");
    expect(out.plainField).toBe("visible");
  });

  it("is idempotent — redacting redacted data is a no-op", () => {
    const once = redactAuditValues({ passwordHash: "secret" });
    expect(redactAuditValues(once)).toEqual(once);
  });
});

describe("verifyChain", () => {
  it("accepts a well-formed chain", () => {
    const env1 = envelope();
    const row1 = rowFrom(env1);
    const env2 = envelope({
      id: "dddddddd-4444-4444-8444-dddddddddddd",
      seq: 2,
      prevHash: row1.hash,
    });
    const row2 = rowFrom(env2);
    const r = verifyChain([row1, row2], "business.audit_logs");
    expect(r.ok).toBe(true);
    expect(r.rows).toBe(2);
    expect(r.head).toBe(row2.hash);
  });

  it("accepts an empty chain", () => {
    const r = verifyChain([], "business.audit_logs");
    expect(r.ok).toBe(true);
    expect(r.rows).toBe(0);
  });

  it("flags a row whose stored hash does not recompute (the out-of-band edit signature)", () => {
    const row = rowFrom(envelope());
    const tampered: AuditChainRow = {
      ...row,
      newValues: { passwordHash: REDACTED, extra: "edited" },
      // stored hash unchanged — recomputation catches the divergence
    };
    const r = verifyChain([tampered], "business.audit_logs");
    expect(r.ok).toBe(false);
    expect(r.divergence?.reason).toMatch(/hash/);
    expect(r.divergence?.id).toBe(ROW_ID);
  });

  it("flags a broken prev_hash link", () => {
    const row1 = rowFrom(envelope());
    const row2 = rowFrom(
      envelope({
        id: "dddddddd-4444-4444-8444-dddddddddddd",
        seq: 2,
        prevHash: "0".repeat(64), // wrong link
      }),
    );
    const r = verifyChain([row1, row2], "business.audit_logs");
    expect(r.ok).toBe(false);
    expect(r.divergence?.reason).toMatch(/prev-link/);
  });

  it("flags a seq gap (a vanished row)", () => {
    const row = rowFrom(envelope({ seq: 7 }));
    const r = verifyChain([row], "business.audit_logs");
    expect(r.ok).toBe(false);
    expect(r.divergence?.reason).toMatch(/seq-order/);
  });

  it("flags a NULL seq row (a chain row can never lack order)", () => {
    const r = verifyChain(
      [rowFrom(envelope({ seq: 1 }))].map((r) => ({ ...r, seq: null })),
      "catalog.platform_audit_logs",
    );
    expect(r.ok).toBe(false);
    expect(r.divergence?.reason).toMatch(/null-seq/);
  });
});

describe("field normalization", () => {
  it("normalizes uuids to lowercase dashed form or throws", () => {
    expect(normalizeUuid("AAAAAAAA-1111-4111-8111-AAAAAAAAAAAA", "id")).toBe(
      "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
    );
    expect(() => normalizeUuid("not-a-uuid", "id")).toThrow(/not a uuid/);
  });

  it("serializes timestamps as millisecond ISO-8601", () => {
    expect(toIsoMs(new Date("2026-11-24T03:00:00.000Z"))).toBe(
      "2026-11-24T03:00:00.000Z",
    );
  });

  it("toJsonValue forces Dates through the JSON gate", () => {
    expect(toJsonValue({ at: new Date("2026-01-01T00:00:00.000Z") })).toEqual({
      at: "2026-01-01T00:00:00.000Z",
    });
    expect(() => toJsonValue({ big: 1n })).toThrow();
  });
});
