import "reflect-metadata";

import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { INestApplicationContext } from "@nestjs/common";
import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  deleteProvisioningFixtureRows,
  selectTenantBySlug,
} from "@myofficehrm/db-catalog";
import {
  SEED_ADMIN_ROLE_KEY,
  SEED_MANAGER_ROLE_KEY,
  SEED_PERMISSIONS,
  SEED_SYSADMIN_ROLE_KEY,
  deleteQualificationType,
  listQualificationTypes,
} from "@myofficehrm/db-business";
import type { TenantId } from "@myofficehrm/types";

import type { RequestMeta } from "./platform/auth/auth.service.js";
import { UserTokenService } from "./platform/auth/user-token.service.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { AuthTokenService } from "./shared/auth/auth.tokens.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import {
  TENANT_EXECUTOR,
  type TenantExecutor,
} from "./shared/db/tenant-executor.js";
import { EntitlementRepository } from "./shared/entitlement/entitlement.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";

/**
 * Operator `invite.js` coverage (P2-T13 review follow-up) — the review's
 * recorded check was manual; this runs the real script end-to-end:
 * spawn `tsx src/invite.ts` (the same unit operators execute), parse the
 * printed JSON from the first `^{` line (the documented convention), and
 * CONSUME the minted token through the real `UserTokenService` so the
 * output contract is proven consumable, not just printable.
 *
 * Sibling cases pin the review fixes: `reset` refuses non-active users
 * (the accept path would reject the link), the user-bound re-issue
 * stores the NORMALIZED email on the token row (acceptInvite runs it
 * verbatim through findUserByNormalizedEmail — display-case would mint
 * a duplicate account), `chk-` slugs are refused, and
 * JOBS_RUNNER_ENABLED="false" parses false through the real
 * validateEnv (z.coerce.boolean truthiness made "false" → true).
 *
 * DB-gated like the sibling suites — needs BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL. `provision.js` seeds the fixture tenant through
 * the same operator path (PROVISIONING_SETUP_TOKEN presented so the
 * run works on a non-virgin catalog).
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL && !!process.env.CATALOG_DATABASE_URL;
// The operator script suite provisions a fresh SaaS-topology tenant. A
// fixed-tenant shell would re-point every resolution at the deployment
// tenant, so beforeAll temporarily removes TENANT_FIXED_ID before the
// env freeze and the spawned operator scripts; afterAll restores the
// ambient shell value. Fixed-posture coverage stays in the provisioning suite.
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 120_000;
const SETUP_TOKEN = "spec-invite-setup-token";

const apiSrc = fileURLToPath(new URL(".", import.meta.url));
const req = createRequire(import.meta.url);
const TSX_CLI = join(
  dirname(req.resolve("tsx/package.json")),
  "dist",
  "cli.mjs",
);
const INVITE_TS = join(apiSrc, "invite.ts");
const PROVISION_TS = join(apiSrc, "provision.ts");

const execFileP = promisify(execFile);
interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Spawn the script exactly as an operator would — node + tsx cli.
 *  JOBS_RUNNER_ENABLED is DELETED from the child env on purpose: the
 *  operator-unset path is what the scripts' own `??= "false"` exists for,
 *  so injecting the var here would mask the code under test. (A caller
 *  may still set it explicitly via `env`.) */
async function runScript(
  file: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<RunResult> {
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    ...env,
  };
  if (!("JOBS_RUNNER_ENABLED" in env)) {
    delete childEnv.JOBS_RUNNER_ENABLED;
  }
  let result: RunResult;
  try {
    const { stdout, stderr } = await execFileP(
      process.execPath,
      [TSX_CLI, file, ...args],
      {
        cwd: apiSrc,
        env: childEnv,
        timeout: TEST_TIMEOUT,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    result = { code: 0, stdout, stderr };
  } catch (error) {
    const e = error as {
      code?: number;
      stdout?: string;
      stderr?: string;
    };
    result = {
      code: typeof e.code === "number" ? e.code : -1,
      stdout: e.stdout ?? "",
      stderr: e.stderr ?? "",
    };
  }
  return result;
}

/** Boot warnings share stdout — parse from the first `^{` line. */
function parseOutput(stdout: string): Record<string, unknown> {
  const i = stdout.indexOf("{");
  if (i < 0) throw new Error(`script printed no JSON: ${stdout.slice(0, 400)}`);
  return JSON.parse(stdout.slice(i)) as Record<string, unknown>;
}

type CatalogDb = Parameters<typeof selectTenantBySlug>[0];
/** The executor reaches the spec by its string token — the same
 *  composition-root escape invite.ts uses for TENANT_DIRECTORY; the
 *  provider name itself stays sealed. */
interface SpecPlatformExecutor {
  run<T>(fn: (db: CatalogDb) => Promise<T>): Promise<T>;
}

let ambientFixedId: string | undefined;
let app: INestApplicationContext;
let context: TenantContext;
let repo: AuthRepository;
let tokens: AuthTokenService;
let userTokens: UserTokenService;
let config: ConfigService;
let platform: SpecPlatformExecutor;
let executor: TenantExecutor;
let entitlementRepo: EntitlementRepository;

const meta: RequestMeta = { userAgent: "invite.integration.spec" };
const PASSWORD = "W1nd0w!Fixture-Long-Password-2026";
const NEW_PASSWORD = "R3s3t!Fixture-Long-Password-2026";

let slug: string;
let tenantId: string;
const ADMIN_EMAIL = "Spec.Admin@Invite-Spec.invalid"; // mixed-case on purpose
const NEW_EMAIL = "New.User@Invite-Spec.invalid";

function inTenant<T>(fn: () => Promise<T>): Promise<T> {
  return context.run({ tenantId: tenantId as TenantId, source: "job" }, fn);
}

beforeAll(async () => {
  if (!DB) return;
  // Set BEFORE the SharedModule import freezes the validated env — the
  // sibling first-run spec documents the freeze-on-import contract.
  ambientFixedId = process.env.TENANT_FIXED_ID;
  delete process.env.TENANT_FIXED_ID;
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.JOBS_RUNNER_ENABLED = "false";

  // Modules are dynamic imports — their static `import { SharedModule }`
  // chains would evaluate the env freeze at file-load, before these
  // set-env lines ran (the sibling first-run spec documents the
  // freeze-on-import contract).
  const [{ SharedModule }, { CatalogModule }, { AuthModule }] =
    await Promise.all([
      import("./shared/shared.module.js"),
      import("./catalog/catalog.module.js"),
      import("./platform/auth/auth.module.js"),
    ]);
  // The REAL provider graph — no shims: CatalogModule contributes the
  // @Global() CryptoModule (real TenantDekService over the env KEK) +
  // the PLATFORM_EXECUTOR provider this spec retrieves by token.
  @Module({ imports: [SharedModule, CatalogModule, AuthModule] })
  class TestInviteModule {}
  app = await NestFactory.createApplicationContext(TestInviteModule, {
    logger: false,
  });
  await app.init();
  context = app.get(TenantContext);
  repo = app.get(AuthRepository);
  tokens = app.get(AuthTokenService);
  userTokens = app.get(UserTokenService);
  config = app.get(ConfigService);
  platform = app.get<SpecPlatformExecutor>("PLATFORM_EXECUTOR");
  executor = app.get<TenantExecutor>(TENANT_EXECUTOR);
  entitlementRepo = app.get(EntitlementRepository);
});

afterAll(async () => {
  if (ambientFixedId !== undefined)
    process.env.TENANT_FIXED_ID = ambientFixedId;
  else delete process.env.TENANT_FIXED_ID;
  if (tenantId === undefined) {
    await app?.close();
    return;
  }
  await inTenant(async () => {
    // seedTenant's full surface — 3 roles + the whole SEED_PERMISSIONS
    // set + the qualification-type vocabulary; grant rows cascade with
    // the role/permission/user deletes.
    for (const email of [ADMIN_EMAIL, NEW_EMAIL]) {
      const user = await repo.findUserByNormalizedEmail(normalizeEmail(email));
      if (user !== undefined) await repo.deleteUser(user.id);
    }
    for (const key of [
      SEED_ADMIN_ROLE_KEY,
      SEED_SYSADMIN_ROLE_KEY,
      SEED_MANAGER_ROLE_KEY,
    ]) {
      const role = await repo.findRoleByKey(key);
      if (role !== undefined) await repo.deleteRole(role.id);
    }
    for (const key of SEED_PERMISSIONS) {
      const perm = await repo.findPermissionByKey(key);
      if (perm !== undefined) await repo.deletePermission(perm.id);
    }
    for (const qt of await executor.withTenant(tenantId, (tx) =>
      listQualificationTypes(tx),
    )) {
      await executor.withTenant(tenantId, (tx) =>
        deleteQualificationType(tx, qt.id),
      );
    }
    await repo.deletePasswordPolicy();
    await repo.deleteAllEvents();
    await entitlementRepo.deleteAllFor(tenantId);
  });
  await platform.run((db) => deleteProvisioningFixtureRows(db, [tenantId]));
  await app?.close();
});

describe("P2-T13 — operator invite.js/reset end-to-end", () => {
  envIt(
    "env contract: JOBS_RUNNER_ENABLED='false' validates to boolean false",
    () => {
      // z.coerce.boolean mapped the string to true — the off switch was
      // inert. Through the real validateEnv it must be boolean false.
      expect(config.get("JOBS_RUNNER_ENABLED")).toBe(false);
    },
  );

  envIt(
    "provision refuses the reserved chk- fixture namespace",
    async () => {
      const run = await runScript(PROVISION_TS, [
        "--slug",
        "chk-rogue",
        "--name",
        "Rogue",
        "--email",
        "r@r.invalid",
        "--display-name",
        "Rogue",
      ]);
      expect(run.code).not.toBe(0);
      expect(run.stderr + run.stdout).toContain("chk-");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "provision seeds the spec tenant + invited admin (operator path)",
    async () => {
      slug = `spec-invite-${Date.now().toString(36)}`;
      const run = await runScript(
        PROVISION_TS,
        [
          "--slug",
          slug,
          "--name",
          "Invite Spec Org",
          "--email",
          ADMIN_EMAIL,
          "--display-name",
          "Spec Admin",
          "--setup-token",
          SETUP_TOKEN,
        ],
        { PROVISIONING_SETUP_TOKEN: SETUP_TOKEN },
      );
      expect(run.code).toBe(0);
      const out = parseOutput(run.stdout);
      expect(out.outcome).toBe("active");
      const tenant = await platform.run((db) => selectTenantBySlug(db, slug));
      expect(tenant).toBeDefined();
      tenantId = tenant!.id;
      // The seeded admin exists as `invited` — the user-bound re-issue
      // target below.
      const admin = await inTenant(() =>
        repo.findUserByNormalizedEmail(normalizeEmail(ADMIN_EMAIL)),
      );
      expect(admin?.status).toBe("invited");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "reset refuses a still-invited user — the accept path would reject it",
    async () => {
      const run = await runScript(INVITE_TS, [
        "reset",
        "--tenant",
        slug,
        "--email",
        ADMIN_EMAIL,
      ]);
      expect(run.code).not.toBe(0);
      expect(run.stderr + run.stdout).toContain("invited");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "invite re-issue on the invited admin: token stores the NORMALIZED email, accept activates",
    async () => {
      const run = await runScript(INVITE_TS, [
        "invite",
        "--tenant",
        slug,
        "--email",
        ADMIN_EMAIL,
      ]);
      expect(run.code).toBe(0);
      const out = parseOutput(run.stdout);
      expect(out.type).toBe("invite");
      const raw = out.token as string;
      expect(raw).toBeTruthy();

      await inTenant(async () => {
        const row = await repo.findUserTokenByHash(tokens.hashToken(raw));
        // Regression for the display-case bug: acceptInvite feeds
        // token.email to findUserByNormalizedEmail verbatim — the row
        // must carry the normalized form or the lookup misses and
        // invite-accept mints a duplicate account.
        expect(row?.email).toBe(normalizeEmail(ADMIN_EMAIL));
        const admin = await repo.findUserByNormalizedEmail(
          normalizeEmail(ADMIN_EMAIL),
        );
        expect(row?.userId).toBe(admin?.id);

        await userTokens.acceptInvite(
          {
            token: raw,
            password: PASSWORD,
            displayName: "Spec Admin",
          },
          meta,
        );
        const after = await repo.findUserByNormalizedEmail(
          normalizeEmail(ADMIN_EMAIL),
        );
        expect(after?.status).toBe("active");
      });
    },
    TEST_TIMEOUT,
  );

  envIt(
    "email-addressed invite: accept creates a NEW active user under the normalized address",
    async () => {
      const run = await runScript(INVITE_TS, [
        "invite",
        "--tenant",
        slug,
        "--email",
        NEW_EMAIL,
        "--display-name",
        "New User",
      ]);
      expect(run.code).toBe(0);
      const raw = parseOutput(run.stdout).token as string;

      await inTenant(async () => {
        await userTokens.acceptInvite(
          { token: raw, password: PASSWORD, displayName: "New User" },
          meta,
        );
        const user = await repo.findUserByNormalizedEmail(
          normalizeEmail(NEW_EMAIL),
        );
        expect(user?.status).toBe("active");
      });
    },
    TEST_TIMEOUT,
  );

  envIt(
    "reset on the now-active admin mints a consumable passwordReset token",
    async () => {
      const run = await runScript(INVITE_TS, [
        "reset",
        "--tenant",
        slug,
        "--email",
        ADMIN_EMAIL,
      ]);
      expect(run.code).toBe(0);
      const out = parseOutput(run.stdout);
      expect(out.type).toBe("passwordReset");
      const raw = out.token as string;

      await inTenant(async () => {
        const row = await repo.findUserTokenByHash(tokens.hashToken(raw));
        expect(row?.type).toBe("passwordReset");
        expect(row?.status).toBe("pending");

        await userTokens.resetPassword(
          { token: raw, newPassword: NEW_PASSWORD },
          meta,
        );
        const used = await repo.findUserTokenByHash(tokens.hashToken(raw));
        expect(used?.status).toBe("used");
      });
    },
    TEST_TIMEOUT,
  );

  // The suppression guard is structural, not behavioral: a booted
  // runner's first tick is JOBS_POLL_INTERVAL_MS (>=1s by schema) AFTER
  // the late bootstrap hook — longer than the scripts' post-init work —
  // so no in-child side effect can observe it. What the spec CAN pin is
  // the mechanism: the ??= line must precede the AppModule import that
  // freezes env (the R2 regression class), and job-runner's own spec
  // covers that the bootstrap gate honors the flag.
  it("scripts keep JOBS_RUNNER_ENABLED ??= ahead of the env freeze", () => {
    for (const file of [INVITE_TS, PROVISION_TS]) {
      const src = readFileSync(file, "utf8");
      const suppress = src.indexOf('JOBS_RUNNER_ENABLED ??= "false"');
      const freeze = src.indexOf('import("./app.module.js")');
      expect(
        suppress,
        `${file}: missing the ??= suppression line`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        freeze,
        `${file}: AppModule import not found`,
      ).toBeGreaterThanOrEqual(0);
      expect(
        suppress,
        `${file}: ??= must run BEFORE the AppModule import freezes env`,
      ).toBeLessThan(freeze);
    }
  });
});
