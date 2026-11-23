import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

/**
 * TOTP mechanism (RFC 6238 over HMAC-SHA-1, 30s step, 6 digits — the
 * `07` §1 MFA architecture seam) + `totpSecret` at-rest encryption
 * (adr/0006: AES-256-GCM, app-level key from `AUTH_TOTP_ENCRYPTION_KEY`
 * — the self-hosted "deployment master key" floor; the per-tenant DEK
 * envelope/`KMSProvider` is the recorded Phase-2 successor per
 * `07` §4 + `adr/0007` cond 10).
 *
 * Pure functions over `node:crypto` — no dependency, fully testable
 * against the RFC vectors.
 */

const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
/** ±1 step — ~60s of client clock skew tolerated either side. */
const TOTP_WINDOW = 1;
const SECRET_BYTES = 20; // 160-bit, RFC 4226 recommended minimum

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str: string): Buffer {
  const cleaned = str.replace(/=+$/, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of cleaned) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error("invalid base32 character");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export interface TotpSecret {
  bytes: Buffer;
  /** base32 — the authenticator-app/manual-entry form. */
  base32: string;
}

export function generateTotpSecret(): TotpSecret {
  const bytes = randomBytes(SECRET_BYTES);
  return { bytes, base32: base32Encode(bytes) };
}

/** RFC 4226 dynamic truncation over HMAC-SHA-1. */
function hotp(secret: Buffer, counter: number, digits: number): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", secret).update(msg).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const code =
    ((digest[offset]! & 0x7f) << 24) |
    (digest[offset + 1]! << 16) |
    (digest[offset + 2]! << 8) |
    digest[offset + 3]!;
  return String(code % 10 ** digits).padStart(digits, "0");
}

export function totpCode(
  secret: Buffer,
  atMs: number,
  digits = TOTP_DIGITS,
): string {
  return hotp(secret, Math.floor(atMs / 1000 / TOTP_STEP_SECONDS), digits);
}

/**
 * Verifies a 6-digit TOTP against the counter window — constant-time
 * comparison per candidate so the check itself is not an oracle.
 */
export function verifyTotp(
  secret: Buffer,
  code: string,
  atMs: number,
): boolean {
  const normalized = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(normalized)) return false;
  const counter = Math.floor(atMs / 1000 / TOTP_STEP_SECONDS);
  for (let w = -TOTP_WINDOW; w <= TOTP_WINDOW; w++) {
    const candidate = hotp(secret, counter + w, TOTP_DIGITS);
    if (
      timingSafeEqual(
        Buffer.from(candidate.padEnd(TOTP_DIGITS, "0")),
        Buffer.from(normalized.padEnd(TOTP_DIGITS, "0")),
      )
    ) {
      return true;
    }
  }
  return false;
}

export function otpauthUrl(input: {
  issuer: string;
  account: string;
  base32Secret: string;
}): string {
  const label = `${encodeURIComponent(input.issuer)}:${encodeURIComponent(input.account)}`;
  const params = new URLSearchParams({
    secret: input.base32Secret,
    issuer: input.issuer,
    algorithm: "SHA1",
    digits: String(TOTP_DIGITS),
    period: String(TOTP_STEP_SECONDS),
  });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ── totpSecret at-rest encryption (AES-256-GCM) ────────────────────────

/**
 * `AUTH_TOTP_ENCRYPTION_KEY` parse — 64-char hex or base64 (32 bytes
 * either way). Returns undefined when unset/invalid so the MFA service
 * can surface "not configured" honestly instead of boot-killing the api
 * (auth must work on the canonical self-host install; MFA simply 503s
 * until the deployment master key exists — adr/0006).
 */
export function parseTotpEncryptionKey(
  raw: string | undefined,
): Buffer | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const value = raw.trim();
  const buf = /^[0-9a-fA-F]{64}$/.test(value)
    ? Buffer.from(value, "hex")
    : Buffer.from(value, "base64");
  return buf.length === 32 ? buf : undefined;
}

const TOTP_ENC_VERSION = "v1";

/**
 * `v1.<iv>.<tag>.<ct>` base64 segments — versioned so a future algorithm
 * migration can read the marker.
 */
export function encryptTotpSecret(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [
    TOTP_ENC_VERSION,
    iv.toString("base64"),
    tag.toString("base64"),
    ct.toString("base64"),
  ].join(".");
}

export function decryptTotpSecret(stored: string, key: Buffer): string {
  const [version, ivB64, tagB64, ctB64] = stored.split(".");
  if (version !== TOTP_ENC_VERSION || !ivB64 || !tagB64 || !ctB64) {
    throw new Error("unrecognized totpSecret envelope");
  }
  const decipher = createDecipheriv(
    "aes-256-gcm",
    key,
    Buffer.from(ivB64, "base64"),
  );
  decipher.setAuthTag(Buffer.from(tagB64, "base64"));
  return Buffer.concat([
    decipher.update(Buffer.from(ctB64, "base64")),
    decipher.final(),
  ]).toString("utf8");
}

// ── Recovery codes ─────────────────────────────────────────────────────

const RECOVERY_CODE_COUNT = 8;
const RECOVERY_CODE_LENGTH = 8;
/** Unambiguous alphabet — no 0/O, 1/I/L confusion on manual re-entry. */
const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
// Largest multiple of the alphabet length ≤ 256 — bytes ≥ this are
// redrawn, otherwise `b % 31` would over-weight indices 0–7
// (256 = 8·31 + 8).
const RECOVERY_REJECT_FROM = 256 - (256 % RECOVERY_ALPHABET.length); // 248

/**
 * Rejection-sample `length` alphabet chars from `bytes`, consuming more
 * randomness via `more()` when the draw runs out. Pure given the byte
 * source — the spec exercises reject boundaries without mocking RNG
 * (exported for that spec; not part of the service API).
 */
export function pickRecoveryChars(
  length: number,
  bytes: Uint8Array,
  more: () => Uint8Array,
): string {
  const chars: string[] = [];
  let pool = bytes;
  while (chars.length < length) {
    for (const b of pool) {
      if (chars.length < length && b < RECOVERY_REJECT_FROM) {
        chars.push(
          // charAt: in-range by construction (b % 31 < 31) and returns
          // `string` — noUncheckedIndexedAccess makes `s[i]` possibly
          // undefined.
          RECOVERY_ALPHABET.charAt(b % RECOVERY_ALPHABET.length),
        );
      }
    }
    if (chars.length < length) pool = more();
  }
  return chars.join("");
}

/**
 * `XXXX-XXXX` groups ×8 — shown ONCE at enrollment, `sha256` at rest
 * (`03` §3 `MfaRecoveryCode.codeHash`).
 */
export function generateRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const code = pickRecoveryChars(RECOVERY_CODE_LENGTH, randomBytes(8), () =>
      randomBytes(8),
    );
    return `${code.slice(0, 4)}-${code.slice(4)}`;
  });
}

export function normalizeRecoveryCode(code: string): string {
  return code.trim().toUpperCase();
}
