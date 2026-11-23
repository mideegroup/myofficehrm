import { describe, expect, it } from "vitest";

import {
  base32Decode,
  base32Encode,
  decryptTotpSecret,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  normalizeRecoveryCode,
  otpauthUrl,
  parseTotpEncryptionKey,
  pickRecoveryChars,
  totpCode,
  verifyTotp,
} from "./totp.js";

/**
 * TOTP mechanism (RFC 6238 vectors) + totpSecret AES-256-GCM at rest
 * (adr/0006) + recovery-code generation — pure crypto, no DB.
 */
describe("base32", () => {
  it("round-trips", () => {
    const bytes = Buffer.from("myofficehrm-secret-20b");
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
  });

  it("encodes to the RFC 4648 alphabet without padding issues", () => {
    expect(base32Encode(Buffer.from("foo"))).toBe("MZXW6");
  });
});

describe("totpCode — RFC 6238 Appendix B vectors (SHA-1, 8 digits)", () => {
  // RFC test secret: ASCII "12345678901234567890".
  const secret = Buffer.from("12345678901234567890");
  const vectors: [number, string][] = [
    [59_000, "94287082"],
    [1_111_111_109_000, "07081804"],
    [1_234_567_890_000, "89005924"],
    [2_000_000_000_000, "69279037"],
  ];

  for (const [atMs, expected] of vectors) {
    it(`T=${atMs / 1000}s → ${expected}`, () => {
      expect(totpCode(secret, atMs, 8)).toBe(expected);
    });
  }
});

describe("verifyTotp — 6-digit window check", () => {
  const secret = Buffer.from("12345678901234567890");
  const at = 1_700_000_000_000;

  it("accepts the current-step code", () => {
    expect(verifyTotp(secret, totpCode(secret, at), at)).toBe(true);
  });

  it("accepts ±1 step (client clock skew)", () => {
    const prev = totpCode(secret, at - 30_000);
    const next = totpCode(secret, at + 30_000);
    expect(verifyTotp(secret, prev, at)).toBe(true);
    expect(verifyTotp(secret, next, at)).toBe(true);
  });

  it("rejects a code two steps out and malformed input", () => {
    const far = totpCode(secret, at - 90_000);
    expect(verifyTotp(secret, far, at)).toBe(false);
    expect(verifyTotp(secret, "12345", at)).toBe(false);
    expect(verifyTotp(secret, "abcdef", at)).toBe(false);
  });
});

describe("generateTotpSecret + otpauthUrl", () => {
  it("mints a 160-bit secret with a valid base32 form", () => {
    const secret = generateTotpSecret();
    expect(secret.bytes.length).toBe(20);
    expect(/^[A-Z2-7]+$/.test(secret.base32)).toBe(true);
  });

  it("builds the enrollment URI", () => {
    const url = otpauthUrl({
      issuer: "myOfficeHRM",
      account: "jane@acme.test",
      base32Secret: "JBSWY3DPEHPK3PXP",
    });
    expect(url).toContain("otpauth://totp/myOfficeHRM:jane%40acme.test");
    expect(url).toContain("secret=JBSWY3DPEHPK3PXP");
    expect(url).toContain("issuer=myOfficeHRM");
  });
});

describe("totpSecret at-rest encryption (AES-256-GCM)", () => {
  const key = Buffer.alloc(32, 7);

  it("parses hex + base64 keys; rejects other lengths", () => {
    expect(parseTotpEncryptionKey("ab".repeat(32))?.length).toBe(32);
    expect(
      parseTotpEncryptionKey(Buffer.alloc(32).toString("base64"))?.length,
    ).toBe(32);
    expect(parseTotpEncryptionKey("tooshort")).toBeUndefined();
    expect(parseTotpEncryptionKey(undefined)).toBeUndefined();
    expect(parseTotpEncryptionKey("")).toBeUndefined();
  });

  it("round-trips with a versioned envelope; wrong key fails", () => {
    const stored = encryptTotpSecret("JBSWY3DPEHPK3PXP", key);
    expect(stored.startsWith("v1.")).toBe(true);
    expect(stored).not.toContain("JBSWY3DPEHPK3PXP");
    expect(decryptTotpSecret(stored, key)).toBe("JBSWY3DPEHPK3PXP");
    expect(() => decryptTotpSecret(stored, Buffer.alloc(32, 9))).toThrow();
  });
});

describe("generateRecoveryCodes", () => {
  it("mints 8 unique grouped codes in the unambiguous alphabet", () => {
    const codes = generateRecoveryCodes();
    expect(codes.length).toBe(8);
    expect(new Set(codes).size).toBe(8);
    for (const code of codes) {
      expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    }
  });

  it("normalizeRecoveryCode uppercases and trims", () => {
    expect(normalizeRecoveryCode(" abcd-efgh ")).toBe("ABCD-EFGH");
  });

  it("pickRecoveryChars rejects bytes ≥248 — no modulo bias (256 = 8·31 + 8)", () => {
    // 248..255 must be skipped, not wrapped: only 100 and 50 survive —
    // 100 % 31 = 7 → 'H', 50 % 31 = 19 → 'W'.
    expect(
      pickRecoveryChars(2, Uint8Array.from([248, 255, 100, 50]), () => {
        throw new Error("unneeded");
      }),
    ).toBe("HW");
  });

  it("pickRecoveryChars draws more bytes when the pool exhausts on rejects", () => {
    const refill = Uint8Array.from([0, 1, 2, 3]);
    const out = pickRecoveryChars(
      2,
      Uint8Array.from([250, 251]), // both rejected → pool empties
      () => refill,
    );
    expect(out).toBe("AB"); // indices 0,1 of the refill
  });
});
