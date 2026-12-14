import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import type { KmsEncryptionContext } from "@myofficehrm/sdk";

/**
 * The envelope grammar for the encryption layer (`<version>.<iv>.<tag>.<ct>`
 * — base64 segments, mirroring the adr/0006 `v1.` convention it
 * supersedes). The versions this file owns:
 *
 *   - `kek1` — a DEK wrapped under the deployment KEK (`tenant_deks.wrapped_dek`)
 *   - `dek1` — a field sealed under a tenant DEK (`bank_accounts.account_number`, …)
 *   - `pdek1` — a field sealed under the PLATFORM DEK (the Account
 *     `platform_users.totp_secret` — adr/0008, catalog/crypto)
 *
 * Every seal draws a FRESH random 12-byte IV — the AES-GCM nonce rule:
 * nonces are never derived, countered, or reused under the same key
 * (reuse is the class-defining GCM defect). AAD binds the envelope to
 * its encryption context so a ciphertext transplanted across tenant,
 * purpose, or field fails authentication rather than decrypting.
 */

export const KEK_WRAP_VERSION = "kek1";
export const DEK_FIELD_VERSION = "dek1";

/**
 * Deterministic context → AAD serialization — sorted keys so the same
 * logical context always produces the same associated data.
 */
export function contextAad(context: KmsEncryptionContext): Buffer {
  const serialized = Object.keys(context)
    .sort()
    .map((k) => `${k}=${context[k]}`)
    .join("|");
  return Buffer.from(serialized, "utf8");
}

export function sealGcm(
  version: string,
  key: Buffer,
  aad: Buffer,
  plaintext: Buffer,
): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return [
    version,
    iv.toString("base64"),
    cipher.getAuthTag().toString("base64"),
    ct.toString("base64"),
  ].join(".");
}

/**
 * Open a `<version>.<iv>.<tag>.<ct>` envelope under `key` + `aad`.
 * Throws on ANY mismatch — wrong version marker, malformed envelope,
 * wrong key, wrong context, tampered bytes. The caller maps the throw
 * to its domain error; the failure must never surface partial material.
 */
export function openGcm(
  expectedVersion: string,
  key: Buffer,
  aad: Buffer,
  stored: string,
): Buffer {
  const parts = stored.split(".");
  if (parts.length !== 4) {
    throw new Error(`unrecognized ${expectedVersion} envelope`);
  }
  const [version, ivB64, tagB64, ctB64] = parts;
  if (
    version !== expectedVersion ||
    ivB64 === undefined ||
    ivB64 === "" ||
    tagB64 === undefined ||
    tagB64 === "" ||
    ctB64 === undefined
  ) {
    throw new Error(`unrecognized ${expectedVersion} envelope`);
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivB64, "base64"),
  );
  decipher.setAAD(aad);
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ctB64, "base64")),
    decipher.final(),
  ]);
}
