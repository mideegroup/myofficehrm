import { generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

import {
  importLicensePublicKey,
  LICENSE_ISSUER,
  LicenseVerificationError,
  verifyLicenseToken,
} from "./license-token.js";

/**
 * Offline license-token verification coverage (P1-T6, adr/0005). A
 * spec-local Ed25519 pair stands in for the vendor keypair — the
 * verification key seam is the public `x` coordinate only, so minting
 * tokens here proves exactly what the deployment checks: signature,
 * issuer, claims, tenant binding — never a network.
 */

const TENANT = "018e4f3a-6f6c-7c12-9b6e-2f2c3f0a1b2c";

let signingKey: CryptoKey;
let publicKeyX: string;
let wrongSigningKey: CryptoKey;

async function mint(
  claims: Record<string, unknown>,
  key: CryptoKey = signingKey,
  issuer: string = LICENSE_ISSUER,
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(issuer)
    .setIssuedAt()
    .sign(key);
}

function validClaims(overrides: Record<string, unknown> = {}) {
  return {
    sub: TENANT,
    jti: "lic_test_01",
    plan: "enterprise",
    features: { "module:payroll-lk": true, "cap:push-relay": false },
    validUntil: "2027-12-31T00:00:00.000Z",
    ...overrides,
  };
}

beforeAll(async () => {
  const pair = await generateKeyPair("EdDSA", { extractable: true });
  signingKey = pair.privateKey as CryptoKey;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey as CryptoKey);
  publicKeyX = jwk.x as string;
  const wrong = await generateKeyPair("EdDSA");
  wrongSigningKey = wrong.privateKey as CryptoKey;
});

async function key() {
  return importLicensePublicKey(publicKeyX);
}

describe("verifyLicenseToken — the happy path", () => {
  it("a correctly-signed license verifies fully offline and yields claims", async () => {
    const token = await mint(validClaims());
    const claims = await verifyLicenseToken(token, await key(), TENANT);
    expect(claims.jti).toBe("lic_test_01");
    expect(claims.plan).toBe("enterprise");
    expect(claims.sub).toBe(TENANT);
    expect(claims.features).toEqual({
      "module:payroll-lk": true,
      "cap:push-relay": false,
    });
    expect(claims.validUntil).toBe("2027-12-31T00:00:00.000Z");
  });

  it("an expired-but-verifiable license STILL verifies — validity is a data claim under grace, not a signature gate", async () => {
    const token = await mint(
      validClaims({ validUntil: "2020-01-01T00:00:00.000Z" }),
    );
    const claims = await verifyLicenseToken(token, await key(), TENANT);
    expect(claims.validUntil).toBe("2020-01-01T00:00:00.000Z");
  });

  it("perpetual license (validUntil null) verifies", async () => {
    const token = await mint(validClaims({ validUntil: null }));
    const claims = await verifyLicenseToken(token, await key(), TENANT);
    expect(claims.validUntil).toBeNull();
  });
});

describe("verifyLicenseToken — forgeries and tampering", () => {
  it("a token signed by a different key is rejected (signature)", async () => {
    const forged = await mint(validClaims(), wrongSigningKey);
    await expect(
      verifyLicenseToken(forged, await key(), TENANT),
    ).rejects.toBeInstanceOf(LicenseVerificationError);
  });

  it("a payload altered after signing is rejected (signature)", async () => {
    const token = await mint(validClaims());
    const [h, p, s] = token.split(".") as [string, string, string];
    const payload = JSON.parse(Buffer.from(p, "base64url").toString());
    payload.plan = "enterprise++";
    const tampered = [
      h,
      Buffer.from(JSON.stringify(payload)).toString("base64url"),
      s,
    ].join(".");
    await expect(
      verifyLicenseToken(tampered, await key(), TENANT),
    ).rejects.toBeInstanceOf(LicenseVerificationError);
  });

  it("a wrong issuer is rejected", async () => {
    const token = await mint(validClaims(), signingKey, "not-the-vendor");
    await expect(
      verifyLicenseToken(token, await key(), TENANT),
    ).rejects.toBeInstanceOf(LicenseVerificationError);
  });

  it("a license bound to a different tenant fails tenant-mismatch", async () => {
    const token = await mint(validClaims());
    await expect(
      verifyLicenseToken(
        token,
        await key(),
        "018e4f3a-0000-7000-8000-000000000000",
      ),
    ).rejects.toMatchObject({ reason: "tenant-mismatch" });
  });
});

describe("verifyLicenseToken — malformed input", () => {
  it("garbage / non-JWS input is rejected", async () => {
    await expect(
      verifyLicenseToken("not-a-jwt", await key(), TENANT),
    ).rejects.toBeInstanceOf(LicenseVerificationError);
  });

  it("missing required claims are rejected", async () => {
    const token = await mint({ sub: TENANT, jti: "lic_x" });
    await expect(
      verifyLicenseToken(token, await key(), TENANT),
    ).rejects.toBeInstanceOf(LicenseVerificationError);
  });

  it("non-boolean feature values are rejected", async () => {
    const token = await mint(validClaims({ features: { "module:x": "yes" } }));
    await expect(
      verifyLicenseToken(token, await key(), TENANT),
    ).rejects.toBeInstanceOf(LicenseVerificationError);
  });

  it("a not-yet-valid license is rejected", async () => {
    const token = await mint(
      validClaims({ validFrom: "2999-01-01T00:00:00.000Z" }),
    );
    await expect(
      verifyLicenseToken(token, await key(), TENANT),
    ).rejects.toMatchObject({ reason: "not-yet-valid" });
  });
});
