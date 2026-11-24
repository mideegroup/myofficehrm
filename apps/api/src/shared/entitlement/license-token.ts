import { ConfigService } from "@nestjs/config";
import {
  errors,
  importJWK,
  jwtVerify,
  type CryptoKey,
  type KeyInput,
} from "jose";

import type { Env } from "../config/env.schema.js";

/**
 * The self-hosted license token — compact JWS, **EdDSA/Ed25519**
 * (adr/0005): asymmetric so every deployment verifies with a
 * *verify-only* public key while the signing private key stays
 * vendor-side (the issuance service is vendor ops — a shared HS256
 * secret in every deployment would be a mint-anything credential).
 *
 * Claim schema:
 *   iss        "myofficehrm-license"      — closed vendor format
 *   sub        catalog tenants.id         — the tenant binding
 *   jti        license id                 — dedupe/audit + sourceVersion
 *   plan       plan code                  — mirrors catalog plan_code
 *   features   Record<string, boolean>    — resolved flags (module:<name> / cap:<name>)
 *   validFrom  ISO instant, optional      — data, not a JWT gate
 *   validUntil ISO instant | null         — data, not a JWT gate
 *   iat        issued-at                  — set by the issuer
 *
 * `validUntil`/`validFrom` are deliberately NOT `exp`/`nbf`: license
 * validity is a datum evaluated under D4's 30-day grace at check time —
 * an expired-in-grace token still verifies (the signature is the gate;
 * the window is business logic). Signature, issuer, required claims,
 * and the tenant binding (`sub === expected tenant`) are verified here.
 */
export const LICENSE_ISSUER = "myofficehrm-license";

/**
 * The vendor's Ed25519 public key — base64url raw `x` coordinate,
 * verify-only, embedded in-repo (adr/0005): a public key is not a
 * secret, and binding it in source keeps "the vendor's key" the default
 * rather than an operator-settable env (which would invite self-minted
 * licenses). Rotation ships with releases; `ENTITLEMENT_LICENSE_PUBLIC_KEY`
 * is the recorded override seam for vendor issuance tests and
 * deployments pinning a rotated key ahead of their release line.
 *
 * NOTE: this is the PLACEHOLDER binding — generated for P1-T6 with the
 * private half discarded (the issuance service that mints real licenses
 * is vendor-side ops, a card non-goal). Rotation is a TRACKED item,
 * not a comment: before the first production token issuance / first
 * paid customer, mint the real vendor keypair, rotate this constant to
 * its public half, and drop the placeholder from the distribution
 * (P1-T6 follow-ups, docs/roadmap/phase-1-backlog.md).
 */
export const VENDOR_LICENSE_PUBLIC_KEY =
  "mXQ3zXKqh5j0fzX9Ljm9bKp2aPFrKPIb2_zS_zx9kno";

/**
 * DI token — the active verification key (base64url Ed25519 public
 * `x`). Provided in SharedModule: `ENTITLEMENT_LICENSE_PUBLIC_KEY` env
 * wins when set, else the embedded vendor key. Specs override the
 * provider with a generated pair's public half (the WELCOME_MAILER
 * pattern — the crypto seam stays injectable).
 */
export const LICENSE_VERIFICATION_KEY = "LICENSE_VERIFICATION_KEY" as const;

export const licenseVerificationKeyProvider = {
  provide: LICENSE_VERIFICATION_KEY,
  inject: [ConfigService],
  useFactory: (config: ConfigService<Env, true>): string =>
    config.get("ENTITLEMENT_LICENSE_PUBLIC_KEY", { infer: true }) ??
    VENDOR_LICENSE_PUBLIC_KEY,
};

/** base64url raw `x` → Ed25519 public key. */
export function importLicensePublicKey(x: string): Promise<CryptoKey> {
  return importJWK(
    { kty: "OKP", crv: "Ed25519", x },
    "EdDSA",
  ) as Promise<CryptoKey>;
}

export interface LicenseClaims {
  /** License id — also the snapshot's `sourceVersion`. */
  jti: string;
  /** Tenant binding — catalog tenants.id this license is issued to. */
  sub: string;
  /** Plan code mirrored into the snapshot. */
  plan: string;
  /** Resolved feature flags (`module:<name>` / `cap:<name>`). */
  features: Record<string, boolean>;
  /** ISO instant the license starts being valid, if bounded. */
  validFrom: string | null;
  /** ISO instant the license stops being valid; null = perpetual. */
  validUntil: string | null;
}

export class LicenseVerificationError extends Error {
  constructor(
    readonly reason:
      "signature" | "issuer" | "claims" | "tenant-mismatch" | "not-yet-valid",
    detail: string,
  ) {
    super(detail);
    this.name = "LicenseVerificationError";
  }
}

function readFeaturesClaim(value: unknown): Record<string, boolean> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new LicenseVerificationError(
      "claims",
      "license 'features' claim must be an object of boolean flags",
    );
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v !== "boolean") {
      throw new LicenseVerificationError(
        "claims",
        `license feature '${k}' must be boolean`,
      );
    }
    out[k] = v;
  }
  return out;
}

function readIsoClaim(
  payload: Record<string, unknown>,
  name: string,
): string | null {
  const v = payload[name];
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || Number.isNaN(Date.parse(v))) {
    throw new LicenseVerificationError(
      "claims",
      `license '${name}' claim must be an ISO-8601 instant`,
    );
  }
  return new Date(v).toISOString();
}

/**
 * Offline signature verification (D4 — no network, no phone-home).
 * `expectedSubject` is the resolved tenant id the caller serves — a
 * token bound to a different tenant fails. Returns the claims for
 * snapshot mapping; throws LicenseVerificationError on any failure.
 */
export async function verifyLicenseToken(
  token: string,
  publicKey: KeyInput,
  expectedSubject: string,
): Promise<LicenseClaims> {
  let payload: Record<string, unknown>;
  try {
    const { payload: claims } = await jwtVerify(token, publicKey, {
      algorithms: ["EdDSA"],
      issuer: LICENSE_ISSUER,
      requiredClaims: ["sub", "jti", "plan", "features", "validUntil"],
    });
    payload = claims;
  } catch (error) {
    if (error instanceof errors.JWTInvalid) {
      throw new LicenseVerificationError("claims", "malformed license token");
    }
    if (error instanceof errors.JWTClaimValidationFailed) {
      const reason = (error as { reason?: string }).reason;
      throw new LicenseVerificationError(
        reason === "iss" ? "issuer" : "claims",
        `license claim rejected: ${error.message}`,
      );
    }
    throw new LicenseVerificationError(
      "signature",
      "license signature invalid",
    );
  }

  const sub = payload["sub"];
  const jti = payload["jti"];
  const plan = payload["plan"];
  if (
    typeof sub !== "string" ||
    typeof jti !== "string" ||
    typeof plan !== "string"
  ) {
    throw new LicenseVerificationError(
      "claims",
      "license sub/jti/plan must be strings",
    );
  }
  if (sub !== expectedSubject) {
    throw new LicenseVerificationError(
      "tenant-mismatch",
      "license is bound to a different tenant",
    );
  }

  const validFrom = readIsoClaim(payload, "validFrom");
  const validUntil = readIsoClaim(payload, "validUntil");
  if (validFrom !== null && Date.parse(validFrom) > Date.now()) {
    throw new LicenseVerificationError(
      "not-yet-valid",
      "license is not valid yet",
    );
  }

  return {
    jti,
    sub,
    plan,
    features: readFeaturesClaim(payload["features"]),
    validFrom,
    validUntil,
  };
}
