import "reflect-metadata";

import { describe, expect, it } from "vitest";

import type { ConfigService } from "@nestjs/config";

import type { AuthRepository } from "../../shared/auth/auth.repository.js";
import type { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type { UserRow } from "../../shared/auth/rows.js";
import type { Env } from "../../shared/config/env.schema.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import type { TenantContext } from "../../shared/tenancy/tenant-context.js";
import type { AuthService } from "./auth.service.js";
import { MfaService } from "./mfa.service.js";
import {
  base32Decode,
  encryptTotpSecret,
  generateTotpSecret,
  parseTotpEncryptionKey,
  totpCode,
  type TotpSecret,
} from "./totp.js";

/**
 * MfaService over stub collaborators — no DB. The DEK path runs REAL
 * crypto (InMemoryTenantKeyStore + EnvKmsProvider); the repository stub
 * holds a single mutable user row so the lazy migration's compare-and-
 * set semantics (and its loss to a concurrent write) are exercised
 * deterministically — the coverage the PR-49 review asked for.
 */

const TENANT = "tenant-1";
const KEK_HEX = "ab".repeat(32);
const ENC_KEY_HEX = "cd".repeat(32);
const META = { ip: "198.51.100.7", userAgent: "mfa-unit-spec/1.0" };

const principal = {
  userId: "u-1",
  sessionId: "s-1",
  tenantId: TENANT,
  user: {
    email: "u@spec.invalid",
    displayName: "Spec",
    status: "active",
    emailVerified: true,
    mfaEnabled: false,
    passwordChangeRequired: false,
  },
  permissions: new Set<string>(),
} as unknown as AuthPrincipal;

interface MutableUser {
  id: string;
  email: string;
  mfaEnabled: boolean;
  totpSecret: string | null;
}

/** A single-row users table — CAS honours the same contract as SQL. */
function stubRepo(row: MutableUser): AuthRepository {
  return {
    findUserById: async (id: string) =>
      id === row.id ? (row as unknown as UserRow) : undefined,
    applyMfaEnrollment: async (input: {
      totpSecret: string;
    }): Promise<void> => {
      row.totpSecret = input.totpSecret;
      row.mfaEnabled = false;
    },
    applyMfaEnabled: async (): Promise<void> => {
      row.mfaEnabled = true;
    },
    migrateTotpSecret: async (
      _userId: string,
      expected: string,
      next: string,
    ): Promise<boolean> => {
      if (row.totpSecret !== expected) return false;
      row.totpSecret = next;
      return true;
    },
    recordAuthEvent: async (): Promise<void> => {},
    listUnusedRecoveryCodes: async () => [],
    markRecoveryCodeUsed: async (): Promise<void> => {},
  } as unknown as AuthRepository;
}

/**
 * A code that GENUINELY verifies under `stale` — now AND after the
 * next step boundary — yet provably sits outside everything `current`
 * accepts: only the stale secret's current- and next-counter codes are
 * candidates, since the previous-counter code would EXPIRE under the
 * stale secret itself if the clock ticks before the service-side
 * verify (the test would then pass on an expired code, proving
 * nothing). `current`'s accepted set is checked across ±2 steps —
 * verifyTotp's ±1 window plus one boundary crossing. Both candidates
 * colliding makes the premise untestable, so fail loudly instead of
 * weakening the assertion to "any bad code fails".
 */
function staleCodeRejected(
  stale: TotpSecret,
  current: TotpSecret,
  atMs: number,
): string {
  const STEP_MS = 30_000;
  const accepted = new Set(
    [-2, -1, 0, 1, 2].map((k) =>
      totpCode(base32Decode(current.base32), atMs + k * STEP_MS),
    ),
  );
  const code = [0, 1]
    .map((k) => totpCode(base32Decode(stale.base32), atMs + k * STEP_MS))
    .find((candidate) => !accepted.has(candidate));
  if (code === undefined) {
    throw new Error(
      "untestable: every stale-window code collides with the current secret",
    );
  }
  return code;
}

function rig(opts: { row: MutableUser; dekWrites: boolean }) {
  const dek = new TenantDekService(
    new InMemoryTenantKeyStore(),
    new EnvKmsProvider(parseKmsMasterKey(KEK_HEX)),
  );
  const config = {
    get: (key: keyof Env | string) =>
      (
        ({
          AUTH_TOTP_ENCRYPTION_KEY: ENC_KEY_HEX,
          AUTH_MFA_ISSUER: "spec",
          AUTH_MFA_DEK_WRITE: opts.dekWrites,
        }) as Record<string, unknown>
      )[key],
  } as unknown as ConfigService<Env, true>;
  const context = {
    require: () => ({ tenantId: TENANT, source: "job" }),
  } as unknown as TenantContext;
  const tokens = {
    hashToken: (raw: string) => `h:${raw}`,
  } as unknown as AuthTokenService;
  const repo = stubRepo(opts.row);
  const service = new MfaService(
    repo,
    tokens,
    {} as unknown as AuthService,
    context,
    dek,
    config,
  );
  return { dek, repo, row: opts.row, service };
}

describe("MfaService — totpSecret writes under AUTH_MFA_DEK_WRITE", () => {
  it("flag OFF — enroll writes v1 and reads do NOT migrate (the expand stage)", async () => {
    const { row, service } = rig({
      row: {
        id: "u-1",
        email: "u@spec.invalid",
        mfaEnabled: false,
        totpSecret: null,
      },
      dekWrites: false,
    });
    const data = await service.enroll(principal, META);
    expect(row.totpSecret!.startsWith("v1.")).toBe(true);
    await service.confirm(
      principal,
      totpCode(base32Decode(data.secret), Date.now()),
      META,
    );
    // The verify read decrypted the legacy envelope but left it in
    // place — nothing writes dek1 while adjacent versions may share
    // the schema (spec 14 §3).
    expect(row.totpSecret!.startsWith("v1.")).toBe(true);
    expect(row.mfaEnabled).toBe(true);
  });

  it("flag ON — a legacy read re-seals to dek1 via compare-and-set", async () => {
    const secret = generateTotpSecret();
    const key = parseTotpEncryptionKey(ENC_KEY_HEX)!;
    const { row, service } = rig({
      row: {
        id: "u-1",
        email: "u@spec.invalid",
        mfaEnabled: true,
        totpSecret: encryptTotpSecret(secret.base32, key),
      },
      dekWrites: true,
    });
    await service.confirm(
      principal,
      totpCode(base32Decode(secret.base32), Date.now()),
      META,
    );
    expect(row.totpSecret!.startsWith("dek1.")).toBe(true);
    expect(row.mfaEnabled).toBe(true);
  });

  it("CAS loss — a concurrent re-enrollment wins; the re-read verifies the CURRENT secret", async () => {
    const secretA = generateTotpSecret(); // the legacy value we read
    const secretB = generateTotpSecret(); // the racing enrollment's secret
    const key = parseTotpEncryptionKey(ENC_KEY_HEX)!;
    const row: MutableUser = {
      id: "u-1",
      email: "u@spec.invalid",
      mfaEnabled: true,
      totpSecret: encryptTotpSecret(secretA.base32, key),
    };
    const { dek, repo, service } = rig({ row, dekWrites: true });

    // Simulate re-enrollment committing between our read and our CAS:
    // the row is rewritten to a NEW dek1 ciphertext and the swap loses.
    const original = repo.migrateTotpSecret.bind(repo);
    repo.migrateTotpSecret = (async (
      userId: string,
      expected: string,
      next: string,
    ) => {
      row.totpSecret = await dek.encryptField({
        tenantId: TENANT,
        field: "users.totp_secret",
        plaintext: secretB.base32,
      });
      return original(userId, expected, next); // CAS-miss → false
    }) as AuthRepository["migrateTotpSecret"];

    // Confirming with the CURRENT secret B succeeds — the bounded
    // re-read decrypted the row that actually won the race.
    await service.confirm(
      principal,
      totpCode(base32Decode(secretB.base32), Date.now()),
      META,
    );
    expect(row.mfaEnabled).toBe(true);
    expect(row.totpSecret!.startsWith("dek1.")).toBe(true);
    // …and the stale secret A never verifies: a second confirm with
    // A's code must fail MFA-style, not succeed on replaced material.
    await expect(
      service.confirm(
        principal,
        staleCodeRejected(secretA, secretB, Date.now()),
        META,
      ),
    ).rejects.toThrow();
  });
});
