import "reflect-metadata";

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { generateKeyPair, SignJWT, type CryptoKey } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { PlatformExecutor } from "@myofficehrm/db-catalog";
import type { TenantId } from "@myofficehrm/types";
import {
  deleteProvisioningFixtureRows,
  findEntitlementByTenant,
  insertTenant,
} from "@myofficehrm/db-catalog";

import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { EntitlementCheckService } from "../../shared/entitlement/entitlement-check.service.js";
import { EntitlementRepository } from "../../shared/entitlement/entitlement.repository.js";
import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import { seedSystemPrincipalFixture } from "../../shared/testing/principal-fixtures.js";
import {
  LICENSE_ISSUER,
  LICENSE_VERIFICATION_KEY,
} from "../../shared/entitlement/license-token.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import {
  PLATFORM_EXECUTOR,
  platformExecutorProvider,
} from "../platform-executor.js";
import { TenantDirectoryPortsModule } from "../tenant-directory-ports.module.js";
import { ENTITLEMENT_ERROR_CODES } from "./errors.js";
import { EntitlementService } from "./entitlement.service.js";

/**
 * Self-hosted coverage (P1-T6, adr/0005) — TENANT_FIXED_ID is set before
 * SharedModule freezes env (the first-run.spec pattern): the license
 * token is the source, verification is offline, a bad signature must
 * never write. A spec-minted Ed25519 pair stands in for the vendor key.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL && !!process.env.CATALOG_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;
const CLI_TIMEOUT = 120_000;

const entitlementSpecDir = fileURLToPath(new URL(".", import.meta.url));
const apiSrc = join(entitlementSpecDir, "..", "..");
const req = createRequire(import.meta.url);
const TSX_CLI = join(
  dirname(req.resolve("tsx/package.json")),
  "dist",
  "cli.mjs",
);
const ENTITLEMENT_TS = join(apiSrc, "entitlement.ts");
const execFileP = promisify(execFile);

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

async function runEntitlementCli(
  args: string[],
  env: Record<string, string>,
): Promise<RunResult> {
  try {
    const { stdout, stderr } = await execFileP(
      process.execPath,
      [TSX_CLI, ENTITLEMENT_TS, ...args],
      {
        cwd: apiSrc,
        env: { ...process.env, ...env },
        timeout: CLI_TIMEOUT,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as { code?: number; stdout?: string; stderr?: string };
    return {
      code: typeof e.code === "number" ? e.code : -1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
}

function parseOutput(stdout: string): Record<string, unknown> {
  const i = stdout.indexOf("{");
  if (i < 0) throw new Error(`script printed no JSON: ${stdout.slice(0, 400)}`);
  return JSON.parse(stdout.slice(i)) as Record<string, unknown>;
}

const FIXED_TENANT = randomUUID();

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let platform: PlatformExecutor;
let entitlement: EntitlementService;
let check: EntitlementCheckService;
let settings: EntitlementRepository;
let signingKey: CryptoKey;
let licensePublicKeyX: string;
let ambientFixedId: string | undefined;

async function mintLicense(claims: Record<string, unknown>): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA" })
    .setIssuer(LICENSE_ISSUER)
    .setIssuedAt()
    .sign(signingKey);
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

beforeAll(async () => {
  if (!DB) return;
  // Fixed-topology env BEFORE the first SharedModule import freezes it.
  ambientFixedId = process.env.TENANT_FIXED_ID;
  process.env.TENANT_FIXED_ID = FIXED_TENANT.toUpperCase();
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);

  const pair = await generateKeyPair("EdDSA", { extractable: true });
  signingKey = pair.privateKey as CryptoKey;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey as CryptoKey);
  licensePublicKeyX = jwk.x as string;

  const { SharedModule } = await import("../../shared/shared.module.js");
  // Global like the prod CryptoModule — the suite can't reach
  // catalog/'s CryptoModule (the element matrix); the in-memory key
  // store over the real env KEK satisfies SharedModule's DEK
  // consumers (the scope-groups shim, same shape).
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
  @Module({
    // The fixed tenant is a real catalog row; use the production global
    // directory port for explicit tenant-id placement fallback.
    imports: [SharedModule, SpecCryptoModule, TenantDirectoryPortsModule],
    providers: [
      platformExecutorProvider,
      PlatformAuditWriter,
      EntitlementService,
      { provide: LICENSE_VERIFICATION_KEY, useValue: jwk.x as string },
    ],
  })
  class TestSelfHostedModule {}
  app = await NestFactory.createApplicationContext(TestSelfHostedModule, {
    logger: false,
  });
  await app.init();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  platform = app.get<PlatformExecutor>(PLATFORM_EXECUTOR);
  entitlement = app.get(EntitlementService);
  check = app.get(EntitlementCheckService);
  settings = app.get(EntitlementRepository);

  // The fixed tenant exists in catalog (provisioning births it; the
  // upload path's bookkeeping update FKs to it).
  await platform.run((db) =>
    insertTenant(db, {
      id: FIXED_TENANT,
      slug: `ent-fixed-${randomUUID().slice(0, 8)}`,
      name: "Spec Fixed Org",
      planCode: "community",
    }),
  );
  await context.run(
    {
      tenantId: FIXED_TENANT as TenantId,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "job",
    },
    () => seedSystemPrincipalFixture(authRepo),
  );
});

afterAll(async () => {
  if (!DB) return;
  try {
    await settings.deleteAllFor(FIXED_TENANT);
    await deleteTenantFixtureRows([FIXED_TENANT]);
    await platform.run((db) =>
      deleteProvisioningFixtureRows(db, [FIXED_TENANT]),
    );
  } finally {
    await app.close();
    if (ambientFixedId !== undefined) {
      process.env.TENANT_FIXED_ID = ambientFixedId;
    } else {
      delete process.env.TENANT_FIXED_ID;
    }
  }
});

describe("self-hosted — no license → community baseline", () => {
  envIt(
    "refresh with no stored token writes the community baseline",
    { timeout: TEST_TIMEOUT },
    async () => {
      const snapshot = await entitlement.refreshSnapshot(
        FIXED_TENANT.toUpperCase(),
      );
      expect(snapshot.source).toBe("community");
      expect(snapshot.planCode).toBe("community");
      expect(snapshot.features).toEqual({});
      expect(await check.hasFeatureFor(FIXED_TENANT, "module:payroll-lk")).toBe(
        false,
      );
    },
  );

  envIt(
    "operator refresh accepts uppercase fixed configuration and uppercase --tenant",
    { timeout: CLI_TIMEOUT },
    async () => {
      for (const args of [
        ["refresh"],
        ["refresh", "--tenant", FIXED_TENANT.toUpperCase()],
      ]) {
        const run = await runEntitlementCli(args, {
          ENTITLEMENT_LICENSE_PUBLIC_KEY: licensePublicKeyX,
          JOBS_RUNNER_ENABLED: "false",
        });
        expect(run.code, run.stderr + run.stdout).toBe(0);
        expect(parseOutput(run.stdout).source).toBe("community");
      }
    },
  );
});

describe("self-hosted — license upload (verify → store → snapshot)", () => {
  envIt(
    "a correctly-signed license stores + snapshots + turns features on",
    { timeout: TEST_TIMEOUT },
    async () => {
      const token = await mintLicense({
        sub: FIXED_TENANT,
        jti: "lic_spec_01",
        plan: "enterprise",
        features: { "module:payroll-lk": true, "cap:push-relay": true },
        validUntil: null,
      });
      const snapshot = await entitlement.uploadLicense(
        FIXED_TENANT.toUpperCase(),
        token,
      );

      expect(snapshot.source).toBe("license");
      expect(snapshot.planCode).toBe("enterprise");
      expect(snapshot.sourceVersion).toBe("lic_spec_01");

      const stored = await settings.readLicenseTokenFor(FIXED_TENANT);
      expect(stored?.token).toBe(token);
      expect(await check.hasFeatureFor(FIXED_TENANT, "module:payroll-lk")).toBe(
        true,
      );
      // Catalog bookkeeping stays truthful for ops reads.
      const row = await platform.run((db) =>
        findEntitlementByTenant(db, FIXED_TENANT),
      );
      expect(row?.licenseTokenId).toBe("lic_spec_01");
      expect(row?.planCode).toBe("enterprise");
    },
  );

  envIt(
    "a license bound to another tenant is refused — nothing is written",
    { timeout: TEST_TIMEOUT },
    async () => {
      const token = await mintLicense({
        sub: randomUUID(),
        jti: "lic_other",
        plan: "enterprise",
        features: { "module:x": true },
        validUntil: null,
      });
      const error = await entitlement
        .uploadLicense(FIXED_TENANT, token)
        .catch((e: unknown) => e);
      expect(errorCode(error)).toBe(
        ENTITLEMENT_ERROR_CODES.LICENSE_TENANT_MISMATCH,
      );
      // The previously-uploaded license is untouched.
      const stored = await settings.readLicenseTokenFor(FIXED_TENANT);
      expect(stored?.token).not.toBe(token);
      expect(
        (await settings.readSnapshotFor(FIXED_TENANT))?.sourceVersion,
      ).toBe("lic_spec_01");
    },
  );

  envIt(
    "a forged token is rejected — signature gate, nothing written",
    { timeout: TEST_TIMEOUT },
    async () => {
      const wrong = await generateKeyPair("EdDSA");
      const forged = await new SignJWT({
        sub: FIXED_TENANT,
        jti: "lic_forged",
        plan: "enterprise",
        features: { "module:everything": true },
        validUntil: null,
      })
        .setProtectedHeader({ alg: "EdDSA" })
        .setIssuer(LICENSE_ISSUER)
        .setIssuedAt()
        .sign(wrong.privateKey as CryptoKey);

      const error = await entitlement
        .uploadLicense(FIXED_TENANT, forged)
        .catch((e: unknown) => e);
      expect(errorCode(error)).toBe(ENTITLEMENT_ERROR_CODES.LICENSE_INVALID);
      const stored = await settings.readLicenseTokenFor(FIXED_TENANT);
      expect(stored?.token).not.toBe(forged);
      expect(await check.hasFeatureFor(FIXED_TENANT, "module:everything")).toBe(
        false,
      );
    },
  );

  envIt(
    "a refresh re-verifies the stored token offline and renews the snapshot",
    { timeout: TEST_TIMEOUT },
    async () => {
      const snapshot = await entitlement.refreshSnapshot(FIXED_TENANT);
      expect(snapshot.source).toBe("license");
      expect(snapshot.sourceVersion).toBe("lic_spec_01");
      expect(await check.hasFeatureFor(FIXED_TENANT, "module:payroll-lk")).toBe(
        true,
      );
    },
  );

  envIt(
    "operator upload accepts uppercase fixed configuration",
    { timeout: CLI_TIMEOUT },
    async () => {
      const token = await mintLicense({
        sub: FIXED_TENANT,
        jti: "lic_spec_cli",
        plan: "enterprise",
        features: { "module:payroll-lk": true },
        validUntil: null,
      });
      const dir = await mkdtemp(join(tmpdir(), "mohr-entitlement-"));
      try {
        const file = join(dir, "license.jwt");
        await writeFile(file, token, "utf8");
        const run = await runEntitlementCli(["upload", "--file", file], {
          ENTITLEMENT_LICENSE_PUBLIC_KEY: licensePublicKeyX,
          JOBS_RUNNER_ENABLED: "false",
        });
        expect(run.code, run.stderr + run.stdout).toBe(0);
        expect(parseOutput(run.stdout).sourceVersion).toBe("lic_spec_cli");
        expect((await settings.readLicenseTokenFor(FIXED_TENANT))?.token).toBe(
          token,
        );
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );
});
