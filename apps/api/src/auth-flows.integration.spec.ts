import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { ExecutionContext, INestApplicationContext } from "@nestjs/common";
import { HttpException, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { NextFunction, Request, Response } from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  connectErasure,
  eraseAccountRows,
  lockUserById,
  setUserStatus,
  SYSTEM_PRINCIPAL_ID,
  touchSession,
} from "@myofficehrm/db-business";
import {
  deleteProvisioningFixtureRows,
  deleteTenantMembership,
  findAccountById,
  findAccountEmailByNormalized,
  findAccountTokenByHash,
  findPlatformSessionById,
  insertAccount,
  insertAccountEmail,
  insertAccountToken,
  insertTenant,
  listAccountEmails,
  listAccountAuthEvents,
  listAccountTokens,
  listMembershipsForTenant,
  listUnusedMfaRecoveryCodes,
  markAccountEmailVerified,
  setAccountDefaultTenant,
  setAccountDefaultTenantIfNull,
  setAccountStatus,
  updateAccountLoginState,
  upsertTenantMembership,
} from "@myofficehrm/db-catalog";
import type { TenantId } from "@myofficehrm/types";

import { AccountAuthService } from "./catalog/accounts/account-auth.service.js";
import { AccountEmailService } from "./catalog/accounts/account-email.service.js";
import { AccountMfaService } from "./catalog/accounts/account-mfa.service.js";
import { AccountTokenService } from "./catalog/accounts/account-token.service.js";
import { AccountsController } from "./catalog/accounts/accounts.controller.js";
import { InviteAcceptService } from "./catalog/accounts/invite-accept.service.js";
import { MembershipReconcileService } from "./catalog/accounts/membership-reconcile.service.js";
import { TenantEntryService } from "./catalog/accounts/tenant-entry.service.js";
import { PlatformAuditWriter } from "./catalog/audit/platform-audit-writer.js";
import { AuthService } from "./platform/auth/auth.service.js";
import {
  MEMBERSHIP_INDEX,
  PLATFORM_SESSION_DIRECTORY,
  type MembershipIndex,
  type PlatformSessionDirectory,
} from "./shared/auth/account-ports.js";
import { AuthGuard } from "./shared/auth/auth.guard.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { AuthTokenService } from "./shared/auth/auth.tokens.js";
import { CredentialsService } from "./shared/auth/credentials.service.js";
import { PLATFORM_SCOPE_KEY } from "./shared/auth/decorators.js";
import {
  AUTH_MAILER,
  type AuthMailer,
  type AuthMailerInput,
} from "./shared/auth/mailer.js";
import type {
  AuthPrincipal,
  PlatformPrincipal,
} from "./shared/auth/principal.js";
import { TenantAccessRepository } from "./shared/auth/tenant-access.repository.js";
import { base32Decode, totpCode } from "./shared/auth/totp.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import {
  TENANT_EXECUTOR,
  type TenantExecutor,
} from "./shared/db/tenant-executor.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import { TenantResolutionMiddleware } from "./shared/tenancy/tenant-resolution.middleware.js";
import type { RequestWithId } from "./shared/request-id/request-id.interceptor.js";
import {
  deleteAccountFixtureRows,
  deleteTenantFixtureRows,
} from "./shared/testing/owner-fixture-teardown.js";
import type { IssuedPlatformTokens } from "./catalog/accounts/account-auth.service.js";
import type { JobRunnerService } from "./shared/jobs/job-runner.service.js";

/**
 * The identity suite (adr/0008, `08` §4 "Identity & principal suite") —
 * the global Account model and the two-step platform→tenant token
 * exchange, end to end through the REAL Nest DI tree (SharedModule +
 * CatalogModule + the tenant-side AuthModule): global login + persistent
 * progressive lockout, MFA under the platform DEK (`pdek1.`), platform
 * refresh rotation/reuse, select-tenant (policy gates, constant-shape
 * denial, no double MFA, tenant-session convergence), the audience split
 * at the real `AuthGuard`, host/token agreement at the real resolution
 * middleware, tenant-local vs global revocation, invite acceptance,
 * verified-only reset, membership reconcile, and Account erasure.
 *
 * Lives at the api composition root (moved from `platform/auth/`): the
 * flows span `catalog/accounts` + `shared/` + `platform/`, and only the
 * root element may import across all three.
 *
 * DB-gated: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL (api pools) +
 * MIGRATION_DATABASE_URL (owner-tier teardown/erasure).
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const T = 90_000;

const PASSWORD = "Initial!Passw0rd9";
const META = { ip: "203.0.113.7", userAgent: "auth-flows-spec/2.0" };
const run8 = randomUUID().slice(0, 8);

/** Tenants by role — each policy scenario gets its own. */
const tenants = {
  a: { id: randomUUID(), slug: `af-a-${run8}` },
  d: { id: randomUUID(), slug: `af-d-${run8}` },
  mfa: { id: randomUUID(), slug: `af-mfa-${run8}` },
  pol: { id: randomUUID(), slug: `af-pol-${run8}` },
  saasMfa: { id: randomUUID(), slug: `af-saasmfa-${run8}` },
  suspended: {
    id: randomUUID(),
    slug: `af-suspended-${run8}`,
    status: "suspended",
  },
};

let app: INestApplicationContext;
let context: TenantContext;
let repo: AuthRepository;
let tokens: AuthTokenService;
let guard: AuthGuard;
let platform: ConstructorParameters<typeof AccountAuthService>[0];
let executor: TenantExecutor;
let accountAuth: AccountAuthService;
let mfa: AccountMfaService;
let accountTokens: AccountTokenService;
let accountEmails: AccountEmailService;
let entry: TenantEntryService;
let invites: InviteAcceptService;
let tenantAuth: AuthService;
let memberships: MembershipIndex;
let sessions: PlatformSessionDirectory;
let dek: TenantDekService;

// Additional fixed-topology contexts share the URL-keyed runtime pools with
// the main context. Keep them open for the rest of the suite and close them
// in afterAll, where no further main-context query can be affected.
const extraIdentityApps: INestApplicationContext[] = [];
const accountIds: string[] = [];
let previousDeploymentTopology: string | undefined;
let previousTenantFixedId: string | undefined;
let previousTenantHostMap: string | undefined;

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run(
    {
      tenantId: tenantId as TenantId,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "job",
    },
    fn,
  );
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
): Promise<HttpException> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
  return err as HttpException;
}

/**
 * Lock-wait checkpoint for the platform_users row-lock race proof. The
 * first waiter on the holder appears as an ungranted `transactionid` lock
 * on the holder's xid; later writers queue as ungranted tuple
 * ExclusiveLocks on `catalog.platform_users`. Counting both shapes by
 * distinct backend proves the queued work really reached the contested row
 * before the holder commits — an unsettled promise alone cannot distinguish
 * "blocked on the row" from "has not reached the database yet".
 */
async function waitForLockWaiters(
  client: Awaited<ReturnType<typeof connectErasure>>,
  expected: number,
  timeoutMs = 4000,
): Promise<void> {
  const xidRows = await client.query<{ xid: string }>(
    "SELECT txid_current() AS xid",
  );
  const xid = xidRows.rows[0]?.xid;
  if (xid === undefined) throw new Error("lock owner has no transaction id");
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const waiting = await client.query<{ n: number }>(
      `SELECT count(DISTINCT pid)::int AS n FROM pg_locks
        WHERE granted = false AND pid <> pg_backend_pid()
          AND (
            (locktype = 'transactionid' AND transactionid = $1)
            OR (locktype = 'tuple'
                AND relation = to_regclass('catalog.platform_users'))
          )`,
      [xid],
    );
    if ((waiting.rows[0]?.n ?? 0) >= expected) return;
    if (Date.now() > deadline) {
      const locks = await client.query(
        `SELECT locktype, transactionid, mode, granted, pid,
                relation::regclass::text AS relation
           FROM pg_locks
          WHERE granted = false
          ORDER BY pid, locktype`,
      );
      throw new Error(
        `expected ${expected} lock waiter(s) on xid ${xid}, saw ${
          waiting.rows[0]?.n ?? 0
        }; ungranted locks: ${JSON.stringify(locks.rows)}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
}

const platformHandler = () => {};
Reflect.defineMetadata(PLATFORM_SCOPE_KEY, true, platformHandler);

function guardCtx(
  request: Record<string, unknown>,
  handler: () => void = () => {},
): ExecutionContext {
  return {
    getHandler: () => handler,
    getClass: () => function StubController() {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/** The real guard on a TENANT route under `tenantId`'s context. */
async function tenantRoute(
  tenantId: string,
  bearer: string,
): Promise<AuthPrincipal> {
  const request: Record<string, unknown> = {
    headers: { authorization: `Bearer ${bearer}` },
  };
  await run(tenantId, () => guard.canActivate(guardCtx(request)));
  return request["authPrincipal"] as AuthPrincipal;
}

/** The real guard on an authenticated `@PlatformScope()` route. */
async function platformRoute(
  bearer: string,
  guardInstance: AuthGuard = guard,
): Promise<PlatformPrincipal> {
  const request: Record<string, unknown> = {
    headers: { authorization: `Bearer ${bearer}` },
  };
  await guardInstance.canActivate(guardCtx(request, platformHandler));
  return request["platformPrincipal"] as PlatformPrincipal;
}

function email(tag: string): string {
  return `${tag}-${randomUUID().slice(0, 8)}@auth-flows.invalid`;
}

/**
 * The real invite → accept path: a tenant-side invited principal + its
 * token, accepted as a NEW person (Account created) or by a signed-in
 * Account (linked).
 */
async function issueInvite(
  tenantId: string,
  address: string,
): Promise<{ userId: string; token: string }> {
  const raw = tokens.mintInviteToken(tenantId);
  const { user } = await run(tenantId, () =>
    repo.inviteNewPrincipal({
      email: address,
      normalizedEmail: address.toLowerCase(),
      displayName: "Flow User",
      tokenHash: tokens.hashToken(raw),
      expiresAt: new Date(Date.now() + 3_600_000),
      invitedBy: SYSTEM_PRINCIPAL_ID,
      audit: {
        action: "user.invite.issue",
        actorType: "system_job",
        entityType: "userToken",
      },
    }),
  );
  return { userId: user.id, token: raw };
}

async function onboard(
  tenantId: string,
  address: string,
  as?: PlatformPrincipal,
): Promise<{ accountId: string; userId: string; token: string }> {
  const invite = await issueInvite(tenantId, address);
  await invites.accept(
    as === undefined
      ? { token: invite.token, password: PASSWORD }
      : { token: invite.token },
    as,
    META,
  );
  const linked = await run(tenantId, () => repo.findUserById(invite.userId));
  const accountId = linked!.platformUserId!;
  if (!accountIds.includes(accountId)) accountIds.push(accountId);
  return { accountId, userId: invite.userId, token: invite.token };
}

/** One reusable fixture hash — the credential itself is constant, and the
 *  suite's assertions are about identity topology, not per-account salts. */
let fixturePasswordHash: string | undefined;
async function fixtureHash(): Promise<string> {
  fixturePasswordHash ??= await app
    .get(CredentialsService)
    .hashPassword(PASSWORD);
  return fixturePasswordHash;
}

/**
 * A catalog Account without invite-acceptance side effects. The pin-specific
 * scenarios need exact pre-existing membership/default combinations, so
 * they construct catalog and principal rows through the same direct query
 * helpers instead of inferring them from the flow under test.
 */
async function insertAccountFixture(address: string): Promise<string> {
  const passwordHash = await fixtureHash();
  const account = await platform.run(async (db) => {
    const row = await insertAccount(db, {
      displayName: "Flow User",
      passwordHash,
      status: "active",
      lastPasswordChangeAt: new Date(),
    });
    await insertAccountEmail(db, {
      platformUserId: row.id,
      email: address,
      normalizedEmail: address.toLowerCase(),
      kind: "primary",
      verifiedAt: new Date(),
    });
    return row;
  });
  accountIds.push(account.id);
  return account.id;
}

/** A linked tenant principal + authoritative membership-index row. */
async function linkMembershipFixture(
  tenantId: string,
  address: string,
  accountId: string,
  status: "active" | "disabled" = "active",
): Promise<string> {
  const user = await run(tenantId, () =>
    repo.createUser({
      platformUserId: accountId,
      email: address,
      normalizedEmail: address.toLowerCase(),
      displayName: "Flow User",
      status,
      createdBy: SYSTEM_PRINCIPAL_ID,
    }),
  );
  await platform.run((db) =>
    upsertTenantMembership(db, {
      platformUserId: accountId,
      tenantId,
      businessUserId: user.id,
      status,
    }),
  );
  return user.id;
}

function controllerRequest(): RequestWithId {
  return { requestId: `spec-pin-${randomUUID()}` } as RequestWithId;
}

function accountsController(): AccountsController {
  return new AccountsController(
    accountAuth,
    mfa,
    accountTokens,
    accountEmails,
    entry,
    invites,
    tokens,
    platform,
    app.get(ConfigService),
  );
}

async function pinThroughController(
  issued: IssuedPlatformTokens,
  tenantId: string,
) {
  return accountsController().setDefaultTenant(
    await principalOf(issued),
    { tenantId },
    controllerRequest(),
  );
}

async function login(
  address: string,
  meta: typeof META = META,
): Promise<IssuedPlatformTokens> {
  const outcome = await accountAuth.login(
    { email: address, password: PASSWORD },
    meta,
  );
  if (outcome.mfaRequired) throw new Error("login unexpectedly required MFA");
  return outcome.issued;
}

async function principalOf(issued: IssuedPlatformTokens) {
  return platformRoute(issued.tokens.accessToken);
}

async function select(issued: IssuedPlatformTokens, tenantId: string) {
  return entry.selectTenant(await principalOf(issued), { tenantId }, META);
}

async function tenantAdminPrincipal(
  tenantId: string,
  address: string,
  tag: string,
): Promise<AuthPrincipal> {
  const { userId } = await onboard(tenantId, address);
  await run(tenantId, async () => {
    let permission = await repo.findPermissionByKey("user:manage");
    permission ??= await repo.createPermission(
      { key: "user:manage", description: "Manage tenant principals" },
      {
        action: "spec.permission.create",
        actorId: SYSTEM_PRINCIPAL_ID,
        actorType: "system_job",
        entityType: "permission",
      },
    );
    const role = await repo.createRole(
      { key: `spec-admin-${tag}`, name: "Spec Administrator" },
      {
        action: "spec.role.create",
        actorId: SYSTEM_PRINCIPAL_ID,
        actorType: "system_job",
        entityType: "role",
      },
    );
    await repo.grantPermissionToRole(role.id, permission.id, {
      action: "spec.role-permission.grant",
      actorId: SYSTEM_PRINCIPAL_ID,
      actorType: "system_job",
      entityType: "role",
    });
    await repo.assignUserRole(
      { userId, roleId: role.id, createdBy: SYSTEM_PRINCIPAL_ID },
      {
        action: "spec.user-role.assign",
        actorId: SYSTEM_PRINCIPAL_ID,
        actorType: "system_job",
        entityType: "userRole",
      },
    );
  });
  const issued = await login(address);
  const entered = await select(issued, tenantId);
  return tenantRoute(tenantId, entered.accessToken);
}

async function seedTenant(t: { id: string; slug: string; status?: string }) {
  await platform.run((db) =>
    insertTenant(db, {
      id: t.id,
      slug: t.slug,
      name: t.slug,
      status: t.status ?? "active",
    }),
  );
  await run(t.id, async () => {
    if ((await repo.findUserById(SYSTEM_PRINCIPAL_ID)) === undefined) {
      await repo.createUser({
        id: SYSTEM_PRINCIPAL_ID,
        userType: "system_job",
        platformUserId: null,
        isVisible: false,
        displayName: "System Job",
        status: "active",
        createdBy: SYSTEM_PRINCIPAL_ID,
      });
    }
  });
}

async function setPolicy(
  tenantId: string,
  patch: Parameters<AuthRepository["updateSecurityPolicy"]>[0],
) {
  await run(tenantId, async () => {
    if ((await repo.getSecurityPolicy()) === undefined) {
      await repo.createSecurityPolicy({ createdBy: SYSTEM_PRINCIPAL_ID });
    }
    await repo.updateSecurityPolicy(patch, {
      action: "spec.policy",
      actorId: SYSTEM_PRINCIPAL_ID,
      actorType: "system_job",
      entityType: "securityPolicy",
    });
  });
}

async function enrollMfa(principal: PlatformPrincipal): Promise<{
  secret: Buffer;
  recoveryCodes: string[];
}> {
  const enrolled = await mfa.enroll(principal, META);
  const secret = base32Decode(enrolled.secret);
  await mfa.confirm(principal, totpCode(secret, Date.now()), META);
  return { secret, recoveryCodes: enrolled.recoveryCodes };
}

async function bootIdentityApp(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { CatalogModule }, { AuthModule }] =
    await Promise.all([
      import("./shared/shared.module.js"),
      import("./catalog/catalog.module.js"),
      import("./platform/auth/auth.module.js"),
    ]);
  @Module({
    imports: [SharedModule, CatalogModule, AuthModule],
    providers: [TenantResolutionMiddleware],
  })
  class TestIdentityModule {}
  const instance = await NestFactory.createApplicationContext(
    TestIdentityModule,
    {
      logger: false,
    },
  );
  await instance.init();
  return instance;
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "cd".repeat(32);
  process.env.JOBS_RUNNER_ENABLED = "false";
  previousDeploymentTopology = process.env.DEPLOYMENT_TOPOLOGY;
  previousTenantFixedId = process.env.TENANT_FIXED_ID;
  previousTenantHostMap = process.env.TENANT_HOST_MAP;
  // Exercise the strictest topology: privileged-role MFA is implied on SaaS.
  process.env.DEPLOYMENT_TOPOLOGY = "saas";
  delete process.env.TENANT_FIXED_ID;
  process.env.TENANT_HOST_MAP = JSON.stringify({
    "d.example.test": tenants.d.slug,
  });
  app = await bootIdentityApp();
  context = app.get(TenantContext);
  repo = app.get(AuthRepository);
  tokens = app.get(AuthTokenService);
  guard = app.get(AuthGuard);
  platform =
    app.get<ConstructorParameters<typeof AccountAuthService>[0]>(
      "PLATFORM_EXECUTOR",
    );
  executor = app.get<TenantExecutor>(TENANT_EXECUTOR);
  accountAuth = app.get(AccountAuthService);
  mfa = app.get(AccountMfaService);
  accountTokens = app.get(AccountTokenService);
  accountEmails = app.get(AccountEmailService);
  entry = app.get(TenantEntryService);
  invites = app.get(InviteAcceptService);
  tenantAuth = app.get(AuthService);
  memberships = app.get<MembershipIndex>(MEMBERSHIP_INDEX);
  sessions = app.get<PlatformSessionDirectory>(PLATFORM_SESSION_DIRECTORY);
  dek = app.get(TenantDekService);
  for (const t of Object.values(tenants)) await seedTenant(t);
}, T);

afterAll(async () => {
  if (!DB) return;
  try {
    const ids = Object.values(tenants).map((t) => t.id);
    await deleteAccountFixtureRows(accountIds);
    await deleteTenantFixtureRows(ids);
    await platform.run((db) => deleteProvisioningFixtureRows(db, ids));
  } finally {
    for (const extra of extraIdentityApps) await extra.close();
    await app.close();
    if (previousDeploymentTopology === undefined) {
      delete process.env.DEPLOYMENT_TOPOLOGY;
    } else {
      process.env.DEPLOYMENT_TOPOLOGY = previousDeploymentTopology;
    }
    if (previousTenantFixedId === undefined) {
      delete process.env.TENANT_FIXED_ID;
    } else {
      process.env.TENANT_FIXED_ID = previousTenantFixedId;
    }
    if (previousTenantHostMap === undefined) {
      delete process.env.TENANT_HOST_MAP;
    } else {
      process.env.TENANT_HOST_MAP = previousTenantHostMap;
    }
  }
}, T);

// ── Global login ──────────────────────────────────────────────────────

describe("global login (07 §1, adr/0008)", () => {
  envIt(
    "an onboarded Account logs in once — platform token + memberships[], refresh sha256-at-rest",
    async () => {
      const address = email("login");
      const { accountId } = await onboard(tenants.a.id, address);
      const issued = await login(address);
      expect(issued.tokens.memberships.map((m) => m.tenantId)).toEqual([
        tenants.a.id,
      ]);
      expect(issued.tokens.defaultTenantId).toBe(tenants.a.id);
      expect(issued.tokens.autoSelectTenantId).toBe(tenants.a.id);
      expect(issued.tokens.account.email).toBe(address);
      const principal = await principalOf(issued);
      expect(principal.accountId).toBe(accountId);
      const row = await platform.run((db) =>
        findPlatformSessionById(db, principal.platformSessionId),
      );
      expect(row!.refreshTokenHash).toBe(tokens.hashToken(issued.refreshToken));
      expect(row!.refreshTokenHash).not.toContain(issued.refreshToken);
    },
    T,
  );

  envIt(
    "uppercase TENANT_FIXED_ID canonicalizes fixed-deployment login auto-entry",
    async () => {
      const address = email("fixed-auto");
      const first = await onboard(tenants.a.id, address);
      const initial = await login(address);
      await onboard(tenants.d.id, address, await principalOf(initial));
      // A valid pin must never outrank deployment pinning: fixed topology is
      // the strongest auto-select precedence level.
      await platform.run((db) =>
        setAccountDefaultTenant(db, first.accountId, tenants.d.id),
      );
      const previousFixed = process.env.TENANT_FIXED_ID;
      process.env.TENANT_FIXED_ID = tenants.a.id.toUpperCase();
      try {
        const fixedApp = await bootIdentityApp();
        extraIdentityApps.push(fixedApp);
        const fixedAuth = fixedApp.get(AccountAuthService);
        const fixedEntry = fixedApp.get(TenantEntryService);
        const fixedContext = fixedApp.get(TenantContext);
        const fixedGuard = fixedApp.get(AuthGuard);

        const outcome = await fixedAuth.login(
          { email: address, password: PASSWORD },
          META,
        );
        if (outcome.mfaRequired) throw new Error("login required MFA");
        const autoTenantId = outcome.issued.tokens.autoSelectTenantId;
        expect(outcome.issued.tokens.defaultTenantId).toBe(tenants.d.id);
        expect(autoTenantId).toBe(tenants.a.id);

        const fixedPrincipal = await platformRoute(
          outcome.issued.tokens.accessToken,
          fixedGuard,
        );
        const entered = await fixedContext.run(
          { tenantId: tenants.a.id as TenantId, source: "fixed" },
          () =>
            fixedEntry.selectTenant(
              fixedPrincipal,
              { tenantId: autoTenantId ?? "" },
              META,
            ),
        );
        expect(entered.tenantId).toBe(tenants.a.id);
      } finally {
        if (previousFixed === undefined) {
          delete process.env.TENANT_FIXED_ID;
        } else {
          process.env.TENANT_FIXED_ID = previousFixed;
        }
      }
    },
    T,
  );

  envIt(
    "constant shape: unknown, wrong password, and non-active all answer INVALID_CREDENTIALS 401; the miss records email_attempted",
    async () => {
      const address = email("shape");
      const { accountId } = await onboard(tenants.a.id, address);
      const ghost = email("ghost");
      const unknown = await expectHttpError(
        accountAuth.login({ email: ghost, password: "x" }, META),
        401,
        "INVALID_CREDENTIALS",
      );
      const wrong = await expectHttpError(
        accountAuth.login({ email: address, password: "Wrong!Pass999" }, META),
        401,
        "INVALID_CREDENTIALS",
      );
      expect(unknown.getResponse()).toEqual(wrong.getResponse());
      const misses = await platform.run((db) =>
        listAccountAuthEvents(db, { emailAttempted: ghost }),
      );
      expect(misses).toHaveLength(1);
      expect(misses[0]!.platformUserId).toBeNull();
      const bound = await platform.run((db) =>
        listAccountAuthEvents(db, {
          platformUserId: accountId,
          eventType: "login",
        }),
      );
      expect(
        bound.some((e) => !e.success && e.failureReason === "bad-credentials"),
      ).toBe(true);
    },
    T,
  );

  envIt(
    "progressive lockout keys on (account, ip) in account_auth_events — survives a fresh service instance; another ip is unaffected",
    async () => {
      const address = email("lock");
      await onboard(tenants.a.id, address);
      for (let i = 0; i < 10; i += 1) {
        await expectHttpError(
          accountAuth.login(
            { email: address, password: "Wrong!Pass999" },
            META,
          ),
          401,
          "INVALID_CREDENTIALS",
        );
      }
      // The correct password is refused from the locked (account, ip)…
      await expectHttpError(
        accountAuth.login({ email: address, password: PASSWORD }, META),
        401,
        "INVALID_CREDENTIALS",
      );
      // …by a FRESH instance too — the count lives in the DB, not memory.
      const fresh = new AccountAuthService(
        platform,
        tokens,
        app.get(CredentialsService),
        memberships,
        app.get(PlatformAuditWriter),
        app.get(ConfigService),
        context,
      );
      await expectHttpError(
        fresh.login({ email: address, password: PASSWORD }, META),
        401,
        "INVALID_CREDENTIALS",
      );
      // A different ip is a different (account, ip) pair.
      const other = await fresh.login(
        { email: address, password: PASSWORD },
        { ...META, ip: "198.51.100.9" },
      );
      expect(other.mfaRequired).toBe(false);
    },
    T,
  );
});

// ── MFA under the platform DEK ────────────────────────────────────────

describe("Account MFA (pdek1. — adr/0008)", () => {
  envIt(
    "enroll seals the TOTP seed as pdek1. (a tenant DEK cannot open it); login challenges; TOTP and a single-use recovery code verify",
    async () => {
      const address = email("mfa");
      const { accountId } = await onboard(tenants.a.id, address);
      const first = await login(address);
      const { secret, recoveryCodes } = await enrollMfa(
        await principalOf(first),
      );

      const account = await platform.run((db) =>
        findAccountById(db, accountId),
      );
      expect(account!.mfaEnabled).toBe(true);
      expect(account!.totpSecret!.startsWith("pdek1.")).toBe(true);
      await dek.ensureDek(tenants.a.id);
      await expect(
        dek.decryptField({
          tenantId: tenants.a.id,
          field: "bank_accounts.account_number",
          ciphertext: account!.totpSecret!,
        }),
      ).rejects.toThrow();

      const challenged = await accountAuth.login(
        { email: address, password: PASSWORD },
        META,
      );
      expect(challenged.mfaRequired).toBe(true);
      if (!challenged.mfaRequired) return;
      const viaTotp = await mfa.verifyChallenge(
        {
          challenge: challenged.mfaChallenge,
          code: totpCode(secret, Date.now()),
        },
        META,
      );
      expect((await principalOf(viaTotp)).mfaVerifiedAt).not.toBeNull();

      const again = await accountAuth.login(
        { email: address, password: PASSWORD },
        META,
      );
      if (!again.mfaRequired) throw new Error("expected challenge");
      await mfa.verifyChallenge(
        { challenge: again.mfaChallenge, recoveryCode: recoveryCodes[0]! },
        META,
      );
      const reuse = await accountAuth.login(
        { email: address, password: PASSWORD },
        META,
      );
      if (!reuse.mfaRequired) throw new Error("expected challenge");
      await expectHttpError(
        mfa.verifyChallenge(
          { challenge: reuse.mfaChallenge, recoveryCode: recoveryCodes[0]! },
          META,
        ),
        401,
        "MFA_FAILED",
      );
    },
    T,
  );

  envIt(
    "a password change kills an outstanding login challenge — half-completed authentication dies with the credential",
    async () => {
      const address = email("mfa-epoch-pw");
      await onboard(tenants.a.id, address);
      const first = await login(address);
      const { secret } = await enrollMfa(await principalOf(first));

      // A second login passes the password gate and holds a live challenge.
      const challenged = await accountAuth.login(
        { email: address, password: PASSWORD },
        META,
      );
      if (!challenged.mfaRequired) throw new Error("expected challenge");

      // The user changes the password from their existing session.
      await accountAuth.changePassword(
        await principalOf(first),
        { currentPassword: PASSWORD, newPassword: "Rotated!Passw0rd55" },
        META,
      );

      // The in-flight challenge was authorized under the retired
      // credential — a valid factor must not complete it anymore.
      await expectHttpError(
        mfa.verifyChallenge(
          {
            challenge: challenged.mfaChallenge,
            code: totpCode(secret, Date.now()),
          },
          META,
        ),
        401,
        "UNAUTHENTICATED",
      );
      // …while a fresh login under the new password challenges fine.
      const renewed = await accountAuth.login(
        { email: address, password: "Rotated!Passw0rd55" },
        META,
      );
      if (!renewed.mfaRequired) throw new Error("expected challenge");
      const issued = await mfa.verifyChallenge(
        { challenge: renewed.mfaChallenge, code: totpCode(secret, Date.now()) },
        META,
      );
      expect((await principalOf(issued)).accountId).not.toBe("");
    },
    T,
  );

  envIt(
    "a completed sign-in email change kills an outstanding login challenge minted against the retired address",
    async () => {
      const address = email("mfa-epoch-em");
      const newAddress = email("mfa-epoch-em-new");
      await onboard(tenants.a.id, address);
      const first = await login(address);
      const principal = await principalOf(first);
      const { secret } = await enrollMfa(principal);

      // The attacker — or the victim on another device — is mid-login:
      // password passed, challenge in hand.
      const challenged = await accountAuth.login(
        { email: address, password: PASSWORD },
        META,
      );
      if (!challenged.mfaRequired) throw new Error("expected challenge");

      // The victim completes a sign-in email change.
      const change = await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          {
            newEmail: newAddress,
            password: PASSWORD,
            code: totpCode(secret, Date.now()),
          },
          META,
        ),
      );
      await accountEmails.confirmEmailChange(
        tokenOf(change.deliveries, "emailChange", newAddress),
        META,
      );

      // The outstanding challenge dies with the retired credential state —
      // valid factor or not, it must never complete into a fresh session.
      await expectHttpError(
        mfa.verifyChallenge(
          {
            challenge: challenged.mfaChallenge,
            code: totpCode(secret, Date.now()),
          },
          META,
        ),
        401,
        "UNAUTHENTICATED",
      );
      // A fresh login at the NEW address still challenges and completes —
      // the epoch kills the past, not the future.
      const renewed = await accountAuth.login(
        { email: newAddress, password: PASSWORD },
        META,
      );
      if (!renewed.mfaRequired) throw new Error("expected challenge");
      await mfa.verifyChallenge(
        { challenge: renewed.mfaChallenge, code: totpCode(secret, Date.now()) },
        META,
      );
    },
    T,
  );
});

// ── Platform refresh ──────────────────────────────────────────────────

describe("platform refresh (13 §4)", () => {
  envIt(
    "rotation-on-use; a never-valid secret does not revoke, but replaying a retained rotated-out credential revokes the family",
    async () => {
      const address = email("refresh");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const psid = tokens.parseRefreshToken(issued.refreshToken)!.sessionId;

      // A well-formed but never-issued `<psid>.<secret>` is only a failed
      // credential: the psid exposed in access tokens must not be global
      // revocation authority.
      const forged = tokens.mintRefreshToken(psid);
      await expectHttpError(
        accountAuth.refresh(forged, META),
        401,
        "UNAUTHENTICATED",
      );
      expect(await sessions.isLive(psid)).not.toBeUndefined();

      const rotated = await accountAuth.refresh(issued.refreshToken, META);
      expect(rotated.refreshToken).not.toBe(issued.refreshToken);
      const rotatedAgain = await accountAuth.refresh(
        rotated.refreshToken,
        META,
      );
      const row = await platform.run((db) => findPlatformSessionById(db, psid));
      expect(row!.previousRefreshTokenHashes).toEqual(
        expect.arrayContaining([
          tokens.hashToken(issued.refreshToken),
          tokens.hashToken(rotated.refreshToken),
        ]),
      );
      // Even the two-generations-old credential is evidence of reuse.
      await expectHttpError(
        accountAuth.refresh(issued.refreshToken, META),
        401,
        "UNAUTHENTICATED",
      );
      // The family is dead — the latest credential dies with it.
      await expectHttpError(
        accountAuth.refresh(rotatedAgain.refreshToken, META),
        401,
        "UNAUTHENTICATED",
      );
      expect(await sessions.isLive(psid)).toBeUndefined();
    },
    T,
  );

  envIt(
    "refresh replay evidence is capped at the newest 20 rotated hashes",
    async () => {
      const address = email("refresh-cap");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const psid = tokens.parseRefreshToken(issued.refreshToken)!.sessionId;
      const chain = [issued.refreshToken];
      let current = issued.refreshToken;
      for (let i = 0; i < 21; i += 1) {
        const rotated = await accountAuth.refresh(current, META);
        chain.push(rotated.refreshToken);
        current = rotated.refreshToken;
      }

      const row = await platform.run((db) => findPlatformSessionById(db, psid));
      expect(row!.previousRefreshTokenHashes).toEqual(
        chain.slice(1, 21).map((credential) => tokens.hashToken(credential)),
      );

      // Outside the retention window a once-valid credential is
      // indistinguishable from a never-valid secret: rejected, but not a
      // family kill. The newest retained rotated-out credential still is.
      await expectHttpError(
        accountAuth.refresh(chain[0]!, META),
        401,
        "UNAUTHENTICATED",
      );
      expect(await sessions.isLive(psid)).not.toBeUndefined();
      await expectHttpError(
        accountAuth.refresh(chain[20]!, META),
        401,
        "UNAUTHENTICATED",
      );
      expect(await sessions.isLive(psid)).toBeUndefined();
    },
    T,
  );
});

// ── Default-tenant preference ─────────────────────────────────────────

describe("default-tenant preference (adr/0008)", () => {
  envIt(
    "PUT /auth/default-tenant is idempotent, last-write-wins, canonicalizes UUID case, and refuses unknown/non-member/disabled/suspended targets with identical shape",
    async () => {
      const address = email("pin-endpoint");
      const accountId = await insertAccountFixture(address);
      await linkMembershipFixture(tenants.a.id, address, accountId);
      await linkMembershipFixture(tenants.d.id, address, accountId);
      await linkMembershipFixture(tenants.pol.id, address, accountId);
      await linkMembershipFixture(tenants.suspended.id, address, accountId);
      await linkMembershipFixture(
        tenants.mfa.id,
        address,
        accountId,
        "disabled",
      );
      const issued = await login(address);

      const first = await pinThroughController(issued, tenants.a.id);
      expect(first.data).toEqual({ defaultTenantId: tenants.a.id });
      expect(
        (await platform.run((db) => findAccountById(db, accountId)))!
          .defaultTenantId,
      ).toBe(tenants.a.id);

      // Re-pinning the same tenant is a successful no-op at the endpoint —
      // explicit preference writes are intentionally idempotent.
      const repeat = await pinThroughController(issued, tenants.a.id);
      expect(repeat.data).toEqual({ defaultTenantId: tenants.a.id });

      const replacement = await pinThroughController(issued, tenants.d.id);
      expect(replacement.data).toEqual({ defaultTenantId: tenants.d.id });
      expect(
        (await platform.run((db) => findAccountById(db, accountId)))!
          .defaultTenantId,
      ).toBe(tenants.d.id);

      // Membership validation happens in JavaScript, so the zod boundary
      // canonicalizes UUID spelling before comparison.
      const upper = await pinThroughController(
        issued,
        tenants.pol.id.toUpperCase(),
      );
      expect(upper.data).toEqual({ defaultTenantId: tenants.pol.id });
      expect(
        (await platform.run((db) => findAccountById(db, accountId)))!
          .defaultTenantId,
      ).toBe(tenants.pol.id);

      const unknown = await expectHttpError(
        pinThroughController(issued, randomUUID()),
        403,
        "TENANT_ACCESS_DENIED",
      );
      const nonMember = await expectHttpError(
        pinThroughController(issued, tenants.saasMfa.id),
        403,
        "TENANT_ACCESS_DENIED",
      );
      const disabled = await expectHttpError(
        pinThroughController(issued, tenants.mfa.id),
        403,
        "TENANT_ACCESS_DENIED",
      );
      const suspendedTenant = await expectHttpError(
        pinThroughController(issued, tenants.suspended.id),
        403,
        "TENANT_ACCESS_DENIED",
      );
      expect(unknown.getResponse()).toEqual(nonMember.getResponse());
      expect(unknown.getResponse()).toEqual(disabled.getResponse());
      expect(unknown.getResponse()).toEqual(suspendedTenant.getResponse());

      // Refusals happen before the write: the last successful preference is
      // retained byte-for-byte and the account surface exposes it unchanged.
      expect(
        (await platform.run((db) => findAccountById(db, accountId)))!
          .defaultTenantId,
      ).toBe(tenants.pol.id);
      const me = await accountsController().account(
        await principalOf(issued),
        controllerRequest(),
      );
      expect(me.data.defaultTenantId).toBe(tenants.pol.id);
    },
    T,
  );

  envIt(
    "an eligible pinned default is auto-selected at login after the fixed-deployment rule",
    async () => {
      const address = email("pin-valid-auto");
      const accountId = await insertAccountFixture(address);
      await linkMembershipFixture(tenants.a.id, address, accountId);
      await linkMembershipFixture(tenants.d.id, address, accountId);

      const unpinned = await login(address);
      expect(unpinned.tokens.defaultTenantId).toBeNull();
      expect(unpinned.tokens.autoSelectTenantId).toBeNull();

      await pinThroughController(unpinned, tenants.d.id);
      const pinned = await login(address);
      expect(pinned.tokens.defaultTenantId).toBe(tenants.d.id);
      expect(pinned.tokens.autoSelectTenantId).toBe(tenants.d.id);
    },
    T,
  );

  envIt(
    "disabled, suspended, and non-member default targets are retained but never auto-selected",
    async () => {
      const disabledAddress = email("pin-disabled");
      const disabledAccount = await insertAccountFixture(disabledAddress);
      await linkMembershipFixture(
        tenants.a.id,
        disabledAddress,
        disabledAccount,
        "disabled",
      );
      await linkMembershipFixture(
        tenants.d.id,
        disabledAddress,
        disabledAccount,
      );
      await linkMembershipFixture(
        tenants.pol.id,
        disabledAddress,
        disabledAccount,
      );
      await platform.run((db) =>
        setAccountDefaultTenant(db, disabledAccount, tenants.a.id),
      );
      const disabledLogin = await login(disabledAddress);
      expect(disabledLogin.tokens.defaultTenantId).toBe(tenants.a.id);
      expect(disabledLogin.tokens.autoSelectTenantId).toBeNull();

      const suspendedAddress = email("pin-suspended");
      const suspendedAccount = await insertAccountFixture(suspendedAddress);
      await linkMembershipFixture(
        tenants.suspended.id,
        suspendedAddress,
        suspendedAccount,
      );
      await linkMembershipFixture(
        tenants.a.id,
        suspendedAddress,
        suspendedAccount,
      );
      await linkMembershipFixture(
        tenants.d.id,
        suspendedAddress,
        suspendedAccount,
      );
      await platform.run((db) =>
        setAccountDefaultTenant(db, suspendedAccount, tenants.suspended.id),
      );
      const suspendedLogin = await login(suspendedAddress);
      expect(suspendedLogin.tokens.defaultTenantId).toBe(tenants.suspended.id);
      expect(suspendedLogin.tokens.autoSelectTenantId).toBeNull();

      const nonMemberAddress = email("pin-nonmember");
      const nonMemberAccount = await insertAccountFixture(nonMemberAddress);
      await linkMembershipFixture(
        tenants.a.id,
        nonMemberAddress,
        nonMemberAccount,
      );
      await linkMembershipFixture(
        tenants.d.id,
        nonMemberAddress,
        nonMemberAccount,
      );
      await platform.run((db) =>
        setAccountDefaultTenant(db, nonMemberAccount, tenants.pol.id),
      );
      const nonMemberLogin = await login(nonMemberAddress);
      expect(nonMemberLogin.tokens.defaultTenantId).toBe(tenants.pol.id);
      expect(nonMemberLogin.tokens.autoSelectTenantId).toBeNull();
    },
    T,
  );

  envIt(
    "a valid pin persists even when tenant entry is MFA-gated — the pin neither bypasses nor is blocked by entry policy",
    async () => {
      await setPolicy(tenants.mfa.id, { requireMfa: true });
      const address = email("pin-mfa-gated");
      const accountId = await insertAccountFixture(address);
      await linkMembershipFixture(tenants.a.id, address, accountId);
      await linkMembershipFixture(tenants.mfa.id, address, accountId);
      const issued = await login(address);

      await expectHttpError(
        select(issued, tenants.mfa.id),
        403,
        "MFA_ENROLLMENT_REQUIRED",
      );
      const pinned = await pinThroughController(issued, tenants.mfa.id);
      expect(pinned.data).toEqual({ defaultTenantId: tenants.mfa.id });
      expect(
        (await platform.run((db) => findAccountById(db, accountId)))!
          .defaultTenantId,
      ).toBe(tenants.mfa.id);
      // The preference write changes no entry semantics: the same platform
      // session is still gated by the tenant's MFA policy.
      await expectHttpError(
        select(issued, tenants.mfa.id),
        403,
        "MFA_ENROLLMENT_REQUIRED",
      );

      const next = await login(address);
      expect(next.tokens.defaultTenantId).toBe(tenants.mfa.id);
      expect(next.tokens.autoSelectTenantId).toBe(tenants.mfa.id);
    },
    T,
  );
});

// ── select-tenant ─────────────────────────────────────────────────────

describe("select-tenant (adr/0008)", () => {
  envIt(
    "happy path — the tenant token passes the real guard under its tenant",
    async () => {
      const address = email("enter");
      const { userId, accountId } = await onboard(tenants.a.id, address);
      const issued = await login(address);
      const entered = await select(issued, tenants.a.id);
      expect(entered.principal.id).toBe(userId);
      expect(entered.passwordChangeRequired).toBe(false);
      const principal = await tenantRoute(tenants.a.id, entered.accessToken);
      expect(principal.userId).toBe(userId);
      expect(principal.accountId).toBe(accountId);
      expect(principal.tenantSessionId).toBe(entered.tenantSessionId);
      const index = await platform.run((db) =>
        listMembershipsForTenant(db, tenants.a.id),
      );
      expect(
        index.find((m) => m.platformUserId === accountId)?.lastAccessedAt,
      ).not.toBeNull();
    },
    T,
  );

  envIt(
    "unknown tenant and non-member answer the IDENTICAL TENANT_ACCESS_DENIED",
    async () => {
      const address = email("deny");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const unknown = await expectHttpError(
        select(issued, randomUUID()),
        403,
        "TENANT_ACCESS_DENIED",
      );
      const nonMember = await expectHttpError(
        select(issued, tenants.d.id),
        403,
        "TENANT_ACCESS_DENIED",
      );
      expect(unknown.getResponse()).toEqual(nonMember.getResponse());
    },
    T,
  );

  envIt(
    "require_mfa: unenrolled → MFA_ENROLLMENT_REQUIRED; enrolled but unverified session → MFA_STEP_UP_REQUIRED (+challenge); step-up enters; a verified session enters with no second prompt",
    async () => {
      await setPolicy(tenants.mfa.id, { requireMfa: true });
      const address = email("req-mfa");
      const { accountId } = await onboard(tenants.mfa.id, address);
      const sessionB = await login(address);
      await expectHttpError(
        select(sessionB, tenants.mfa.id),
        403,
        "MFA_ENROLLMENT_REQUIRED",
      );
      // Session A enrolls (confirm marks A verified); B stays unverified.
      const sessionA = await login(address);
      await enrollMfa(await principalOf(sessionA));
      const stepUp = await expectHttpError(
        select(sessionB, tenants.mfa.id),
        401,
        "MFA_STEP_UP_REQUIRED",
      );
      const details = (
        stepUp.getResponse() as { details: { mfaChallenge: string } }
      ).details;
      expect(details.mfaChallenge).toBeTruthy();
      // No double 2FA: the verified session A enters directly.
      const viaA = await select(sessionA, tenants.mfa.id);
      expect(viaA.tenantId).toBe(tenants.mfa.id);
      // B steps up once, then enters.
      const secretBytes = await mfaSecretOf(accountId);
      await mfa.stepUp(
        await principalOf(sessionB),
        {
          challenge: details.mfaChallenge,
          code: totpCode(secretBytes, Date.now()),
        },
        META,
      );
      const viaB = await select(sessionB, tenants.mfa.id);
      expect(viaB.tenantId).toBe(tenants.mfa.id);
    },
    T,
  );

  envIt(
    "SaaS implies MFA for privileged tenant roles even when the tenant policy does not require it",
    async () => {
      const address = email("saas-admin");
      const { userId } = await onboard(tenants.pol.id, address);
      await run(tenants.pol.id, async () => {
        const role = await repo.createRole(
          {
            key: "tenant-admin",
            name: "Tenant Administrator",
            isSystem: true,
          },
          {
            action: "spec.role.create",
            actorId: SYSTEM_PRINCIPAL_ID,
            actorType: "system_job",
            entityType: "role",
          },
        );
        await repo.assignUserRole(
          { userId, roleId: role.id, createdBy: SYSTEM_PRINCIPAL_ID },
          {
            action: "spec.user-role.assign",
            actorId: SYSTEM_PRINCIPAL_ID,
            actorType: "system_job",
            entityType: "userRole",
          },
        );
      });

      const issued = await login(address);
      await expectHttpError(
        select(issued, tenants.pol.id),
        403,
        "MFA_ENROLLMENT_REQUIRED",
      );

      // The mandate is role-scoped, not tenant-wide: an unprivileged member
      // of the same tenant still enters under the default policy.
      const ordinaryAddress = email("saas-ordinary");
      await onboard(tenants.pol.id, ordinaryAddress);
      const ordinary = await login(ordinaryAddress);
      expect((await select(ordinary, tenants.pol.id)).tenantId).toBe(
        tenants.pol.id,
      );
    },
    T,
  );

  envIt(
    "SaaS rejects an empty MFA method policy; a legacy empty row still admits a verified privileged administrator",
    async () => {
      const address = email("saas-mfa-methods");
      const { userId } = await onboard(tenants.saasMfa.id, address);
      await run(tenants.saasMfa.id, async () => {
        const audit = {
          actorId: SYSTEM_PRINCIPAL_ID,
          actorType: "system_job" as const,
        };
        let permission = await repo.findPermissionByKey("settings:write");
        permission ??= await repo.createPermission(
          { key: "settings:write", description: "Write tenant settings" },
          {
            ...audit,
            action: "spec.permission.create",
            entityType: "permission",
          },
        );
        const role = await repo.createRole(
          {
            key: "tenant-admin",
            name: "Tenant Administrator",
            isSystem: true,
          },
          {
            ...audit,
            action: "spec.role.create",
            entityType: "role",
          },
        );
        await repo.grantPermissionToRole(role.id, permission.id, {
          ...audit,
          action: "spec.role-permission.grant",
          entityType: "role",
        });
        await repo.assignUserRole(
          { userId, roleId: role.id, createdBy: SYSTEM_PRINCIPAL_ID },
          {
            ...audit,
            action: "spec.user-role.assign",
            entityType: "userRole",
          },
        );
      });

      const issued = await login(address);
      await enrollMfa(await principalOf(issued));
      const entered = await select(issued, tenants.saasMfa.id);
      const admin = await tenantRoute(tenants.saasMfa.id, entered.accessToken);
      expect(admin.permissions.has("settings:write")).toBe(true);

      // Create the real row through the administrative surface first, so the
      // rejected empty write must prove it leaves the existing method intact.
      await run(tenants.saasMfa.id, () =>
        tenantAuth.updateSecurityPolicy(
          admin,
          { sessionIdleMinutes: 60 },
          META,
        ),
      );
      await expectHttpError(
        run(tenants.saasMfa.id, () =>
          tenantAuth.updateSecurityPolicy(
            admin,
            { allowedMfaMethods: [] },
            META,
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );
      expect(
        (await run(tenants.saasMfa.id, () => tenantAuth.getSecurityPolicy()))
          .allowedMfaMethods,
      ).toEqual(["totp"]);

      // Rows already empty before the write guard remain recoverable: the
      // SaaS mandate heals them to the sole supported method instead of
      // locking every privileged administrator out of the repair surface.
      await setPolicy(tenants.saasMfa.id, { allowedMfaMethods: [] });
      expect((await select(issued, tenants.saasMfa.id)).tenantId).toBe(
        tenants.saasMfa.id,
      );
    },
    T,
  );

  envIt(
    "password profile below the tenant floor → passwordChangeRequired (never a silent pass); sso_enforced → TENANT_ACCESS_DENIED",
    async () => {
      await setPolicy(tenants.pol.id, { minPasswordLength: 40 });
      const address = email("pol");
      await onboard(tenants.pol.id, address);
      const issued = await login(address);
      const entered = await select(issued, tenants.pol.id);
      expect(entered.passwordChangeRequired).toBe(true);
      const principal = await tenantRoute(tenants.pol.id, entered.accessToken);
      expect(principal.user.passwordChangeRequired).toBe(true);

      await setPolicy(tenants.pol.id, { ssoEnforced: true });
      await expectHttpError(
        select(issued, tenants.pol.id),
        403,
        "TENANT_ACCESS_DENIED",
      );
      await setPolicy(tenants.pol.id, {
        ssoEnforced: false,
        minPasswordLength: 12,
      });
    },
    T,
  );

  envIt(
    "tenant-session convergence: re-select reuses; an expired session is revoked + reminted; concurrent selects converge on one row",
    async () => {
      const address = email("converge");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const first = await select(issued, tenants.a.id);
      const second = await entry.selectTenant(
        await principalOf(issued),
        { tenantId: tenants.a.id, tenantSessionId: randomUUID() },
        META,
      );
      expect(second.tenantSessionId).toBe(first.tenantSessionId);

      // Idle-expire it → the next entry revokes ('expired') and remints.
      await executor.withTenant(tenants.a.id, (tx) =>
        touchSession(tx, first.tenantSessionId, {
          lastUsedAt: new Date(Date.now() - 7_200_000),
          idleExpiresAt: new Date(Date.now() - 60_000),
        }),
      );
      await expectHttpError(
        tenantRoute(tenants.a.id, first.accessToken),
        401,
        "UNAUTHENTICATED",
      );
      const third = await select(issued, tenants.a.id);
      expect(third.tenantSessionId).not.toBe(first.tenantSessionId);
      const old = await run(tenants.a.id, () =>
        repo.findSession(first.tenantSessionId),
      );
      expect(old!.revokedReason).toBe("expired");
      expect(old!.updatedBy).toBe(SYSTEM_PRINCIPAL_ID);

      const fresh = await login(address);
      const principal = await principalOf(fresh);
      const raced = await Promise.all(
        Array.from({ length: 5 }, () =>
          entry.selectTenant(principal, { tenantId: tenants.a.id }, META),
        ),
      );
      expect(new Set(raced.map((r) => r.tenantSessionId)).size).toBe(1);
    },
    T,
  );
});

describe("automatic stale-binding revocation", () => {
  envIt(
    "stamps the system actor, replaces the stale principal binding and ignores session hints",
    async () => {
      const address = email("stale-binding");
      const incoming = await onboard(tenants.a.id, address);
      const previous = await onboard(tenants.a.id, email("previous-binding"));
      const issued = await login(address);
      const principal = await principalOf(issued);
      const now = new Date();
      const stale = await run(tenants.a.id, () =>
        repo.createSession({
          userId: previous.userId,
          platformSessionId: principal.platformSessionId,
          lastUsedAt: now,
          idleExpiresAt: new Date(now.getTime() + 600_000),
          expiresAt: new Date(now.getTime() + 3_600_000),
        }),
      );
      const entered = await entry.selectTenant(
        principal,
        { tenantId: tenants.a.id, tenantSessionId: stale.id },
        META,
      );
      expect(entered.tenantSessionId).not.toBe(stale.id);
      const revoked = await run(tenants.a.id, () => repo.findSession(stale.id));
      expect(revoked).toMatchObject({
        userId: previous.userId,
        revokedReason: "principal-revoked",
        updatedBy: SYSTEM_PRINCIPAL_ID,
      });
      expect(revoked!.revokedAt).not.toBeNull();
      const replacement = await run(tenants.a.id, () =>
        repo.findSession(entered.tenantSessionId),
      );
      expect(replacement).toMatchObject({
        userId: incoming.userId,
        platformSessionId: principal.platformSessionId,
        createdBy: incoming.userId,
        revokedAt: null,
      });
      const repeated = await select(issued, tenants.a.id);
      expect(repeated.tenantSessionId).toBe(entered.tenantSessionId);
    },
    T,
  );
});

// ── Audience split + host/token agreement ─────────────────────────────

describe("token audiences + tenant resolution (adr/0008)", () => {
  envIt(
    "a platform token on a tenant route and a tenant token on a @PlatformScope route are both 401",
    async () => {
      const address = email("aud");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const entered = await select(issued, tenants.a.id);
      await expectHttpError(
        tenantRoute(tenants.a.id, issued.tokens.accessToken),
        401,
        "UNAUTHENTICATED",
      );
      await expectHttpError(
        platformRoute(entered.accessToken),
        401,
        "UNAUTHENTICATED",
      );
    },
    T,
  );

  envIt(
    "cross-tenant replay → 401; host/token disagreement at the resolution middleware → 401",
    async () => {
      const address = email("replay");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const entered = await select(issued, tenants.a.id);
      await expectHttpError(
        tenantRoute(tenants.d.id, entered.accessToken),
        401,
        "UNAUTHENTICATED",
      );

      const middleware = app.get(TenantResolutionMiddleware);
      const next: { err?: unknown } = {};
      await middleware.use(
        {
          headers: {
            host: "d.example.test",
            authorization: `Bearer ${entered.accessToken}`,
          },
          query: {},
          path: "/api/me",
        } as unknown as Request,
        {} as Response,
        ((err?: unknown) => {
          next.err = err;
        }) as NextFunction,
      );
      expect(next.err).toBeInstanceOf(HttpException);
      expect((next.err as HttpException).getStatus()).toBe(401);
    },
    T,
  );

  envIt(
    "a host-resolved origin offers only its usable workspace and refuses selection of another tenant",
    async () => {
      const address = email("host-bound");
      await onboard(tenants.a.id, address);
      const initial = await login(address);
      await onboard(tenants.d.id, address, await principalOf(initial));
      expect(
        (await login(address)).tokens.memberships.map((m) => m.tenantId).sort(),
      ).toEqual([tenants.a.id, tenants.d.id].sort());

      const hostD = {
        tenantId: tenants.d.id as TenantId,
        source: "host-map" as const,
      };
      const hostLogin = await context.run(hostD, () =>
        accountAuth.login({ email: address, password: PASSWORD }, META),
      );
      if (hostLogin.mfaRequired) throw new Error("login required MFA");
      expect(
        hostLogin.issued.tokens.memberships.map((m) => m.tenantId),
      ).toEqual([tenants.d.id]);
      // The implicit pin stayed on tenant a, but host binding removes a from
      // the usable workspace before preference ordering is evaluated — the
      // hint is ignored, never repaired, and never grants cross-host entry.
      expect(hostLogin.issued.tokens.defaultTenantId).toBe(tenants.a.id);
      expect(hostLogin.issued.tokens.autoSelectTenantId).toBe(tenants.d.id);
      // The preference write is global Account self-service: host binding
      // constrains visibility/use, never validation of a real active
      // membership. Move the pin to this host first so the cross-host write
      // back to tenant a is an observable change rather than a no-op.
      const sameHostPin = await context.run(hostD, () =>
        pinThroughController(hostLogin.issued, tenants.d.id),
      );
      expect(sameHostPin.data).toEqual({ defaultTenantId: tenants.d.id });
      const crossHostPin = await context.run(hostD, () =>
        pinThroughController(hostLogin.issued, tenants.a.id),
      );
      expect(crossHostPin.data).toEqual({ defaultTenantId: tenants.a.id });
      expect(
        (await platform.run((db) =>
          findAccountById(db, hostLogin.issued.tokens.account.id),
        ))!.defaultTenantId,
      ).toBe(tenants.a.id);

      // The successful cross-host pin remains invisible to auto-select on
      // this host: host filtering still wins before preference ordering, so
      // the only usable workspace here is tenant d.
      const repinnedHostLogin = await context.run(hostD, () =>
        accountAuth.login({ email: address, password: PASSWORD }, META),
      );
      if (repinnedHostLogin.mfaRequired) {
        throw new Error("login required MFA");
      }
      expect(
        repinnedHostLogin.issued.tokens.memberships.map((m) => m.tenantId),
      ).toEqual([tenants.d.id]);
      expect(repinnedHostLogin.issued.tokens.defaultTenantId).toBe(
        tenants.a.id,
      );
      expect(repinnedHostLogin.issued.tokens.autoSelectTenantId).toBe(
        tenants.d.id,
      );

      await expectHttpError(
        context.run(hostD, () => select(hostLogin.issued, tenants.a.id)),
        403,
        "TENANT_ACCESS_DENIED",
      );
      const hostEntry = await context.run(hostD, () =>
        select(hostLogin.issued, tenants.d.id),
      );
      expect(hostEntry.tenantId).toBe(tenants.d.id);
      // UUID spelling is case-insensitive: a client replaying uppercase
      // configuration/input still names the host's tenant.
      const uppercaseEntry = await context.run(hostD, () =>
        select(hostLogin.issued, tenants.d.id.toUpperCase()),
      );
      expect(uppercaseEntry.tenantId).toBe(tenants.d.id);

      // The neutral token-resolved origin still exposes every membership.
      const neutralEntry = await select(hostLogin.issued, tenants.a.id);
      expect(neutralEntry.tenantId).toBe(tenants.a.id);
    },
    T,
  );
});

// ── Revocation scopes ─────────────────────────────────────────────────

describe("revocation — tenant-local vs global (adr/0008)", () => {
  envIt(
    "a tenant-admin revoke kills that tenant's session only; the other tenant stays live",
    async () => {
      const address = email("local");
      const first = await onboard(tenants.a.id, address);
      const issued = await login(address);
      await onboard(tenants.d.id, address, await principalOf(issued));
      expect(
        (await platform.run((db) => findAccountById(db, first.accountId)))!.id,
      ).toBe(first.accountId);
      const inA = await select(issued, tenants.a.id);
      const inD = await select(issued, tenants.d.id);
      await run(tenants.a.id, () =>
        repo.revokeSession(
          inA.tenantSessionId,
          "admin-revoke",
          SYSTEM_PRINCIPAL_ID,
        ),
      );
      await expectHttpError(
        tenantRoute(tenants.a.id, inA.accessToken),
        401,
        "UNAUTHENTICATED",
      );
      // Refresh/reselect must not silently recreate the admin-revoked device
      // under the same platform session. A fresh global sign-in (new psid)
      // is the re-entry path.
      await expectHttpError(
        select(issued, tenants.a.id),
        403,
        "TENANT_ACCESS_DENIED",
      );
      const fresh = await login(address);
      const reentered = await select(fresh, tenants.a.id);
      expect(reentered.tenantSessionId).not.toBe(inA.tenantSessionId);
      expect((await tenantRoute(tenants.d.id, inD.accessToken)).tenantId).toBe(
        tenants.d.id,
      );
    },
    T,
  );

  envIt(
    "password change and logout kill every tenant session derived from the platform session (psid)",
    async () => {
      const address = email("global");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const inA = await select(issued, tenants.a.id);
      const renewed = await accountAuth.changePassword(
        await principalOf(issued),
        { currentPassword: PASSWORD, newPassword: "Changed!Passw0rd77" },
        META,
      );
      await expectHttpError(
        tenantRoute(tenants.a.id, inA.accessToken),
        401,
        "UNAUTHENTICATED",
      );
      // The caller's fresh platform session re-enters…
      const reentered = await select(renewed, tenants.a.id);
      await tenantRoute(tenants.a.id, reentered.accessToken);
      // …until global sign-out.
      await accountAuth.logout({ refreshToken: renewed.refreshToken }, META);
      await expectHttpError(
        tenantRoute(tenants.a.id, reentered.accessToken),
        401,
        "UNAUTHENTICATED",
      );
    },
    T,
  );
});

// ── Principal status transitions + invitation lifecycle ───────────────

describe("principal status transitions and invitation lifecycle", () => {
  envIt(
    "active principals disable and reactivate atomically, revoking sessions and mirroring the membership index",
    async () => {
      const admin = await tenantAdminPrincipal(
        tenants.a.id,
        email("transition-admin"),
        "transition",
      );
      const targetAddress = email("transition-target");
      const target = await onboard(tenants.a.id, targetAddress);
      const issued = await login(targetAddress);
      const entered = await select(issued, tenants.a.id);

      await run(tenants.a.id, () =>
        tenantAuth.setPrincipalStatus(admin, target.userId, "disabled", META),
      );
      expect(
        (await run(tenants.a.id, () => repo.findUserById(target.userId)))!
          .status,
      ).toBe("disabled");
      const disabledSessions = await run(tenants.a.id, () =>
        repo.listSessionsForUser(target.userId),
      );
      expect(
        disabledSessions.find((s) => s.id === entered.tenantSessionId),
      ).toMatchObject({
        revokedReason: "principal-revoked",
        updatedBy: admin.userId,
      });
      let indexRows = await platform.run((db) =>
        listMembershipsForTenant(db, tenants.a.id),
      );
      expect(
        indexRows.find((m) => m.businessUserId === target.userId)?.status,
      ).toBe("disabled");

      await run(tenants.a.id, () =>
        tenantAuth.setPrincipalStatus(admin, target.userId, "active", META),
      );
      expect(
        (await run(tenants.a.id, () => repo.findUserById(target.userId)))!
          .status,
      ).toBe("active");
      indexRows = await platform.run((db) =>
        listMembershipsForTenant(db, tenants.a.id),
      );
      expect(
        indexRows.find((m) => m.businessUserId === target.userId)?.status,
      ).toBe("active");
    },
    T,
  );

  envIt(
    "an invitation cannot be disabled; revoking it revokes pending tokens and attributes the event to the acting admin",
    async () => {
      const admin = await tenantAdminPrincipal(
        tenants.a.id,
        email("status-admin"),
        "status",
      );
      const invite = await issueInvite(tenants.a.id, email("status-invite"));

      await expectHttpError(
        run(tenants.a.id, () =>
          tenantAuth.setPrincipalStatus(admin, invite.userId, "disabled", META),
        ),
        409,
        "PRINCIPAL_STATUS_INVALID",
      );
      expect(
        (await run(tenants.a.id, () => repo.findUserById(invite.userId)))!
          .status,
      ).toBe("invited");

      await run(tenants.a.id, () =>
        tenantAuth.setPrincipalStatus(admin, invite.userId, "revoked", META),
      );
      const revoked = await run(tenants.a.id, () =>
        repo.findUserById(invite.userId),
      );
      expect(revoked!.status).toBe("revoked");
      const tokensForUser = await run(tenants.a.id, () =>
        repo.listUserTokensForUser(invite.userId),
      );
      expect(tokensForUser).toHaveLength(1);
      expect(tokensForUser[0]!.status).toBe("revoked");
      expect(tokensForUser[0]!.usedAt).toBeNull();
      expect(tokensForUser[0]!.updatedBy).toBe(admin.userId);

      const events = await run(tenants.a.id, () =>
        repo.listEvents({
          userId: invite.userId,
          eventType: "principal-status-change",
        }),
      );
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        userId: invite.userId,
        createdBy: admin.userId,
        failureReason: "invited->revoked",
        success: true,
      });

      await expectHttpError(
        run(tenants.a.id, () =>
          tenantAuth.setPrincipalStatus(admin, invite.userId, "active", META),
        ),
        409,
        "PRINCIPAL_STATUS_INVALID",
      );
      expect(
        (await run(tenants.a.id, () => repo.findUserById(invite.userId)))!
          .status,
      ).toBe("revoked");
    },
    T,
  );

  envIt(
    "a revoked/ineligible invitation never creates a catalog Account — token invalidation and accept preflight both fail closed",
    async () => {
      const admin = await tenantAdminPrincipal(
        tenants.a.id,
        email("invite-revoker"),
        "invite-revoker",
      );

      // The service transition invalidates the pending token itself.
      const revokedAddress = email("revoked-invite");
      const revokedInvite = await issueInvite(tenants.a.id, revokedAddress);
      await run(tenants.a.id, () =>
        tenantAuth.setPrincipalStatus(
          admin,
          revokedInvite.userId,
          "revoked",
          META,
        ),
      );
      await expectHttpError(
        invites.accept(
          { token: revokedInvite.token, password: PASSWORD },
          undefined,
          META,
        ),
        400,
        "INVALID_USER_TOKEN",
      );
      // Defense in depth: even when legacy/direct writes leave a pending token
      // pointing at an ineligible principal, preflight rejects before catalog
      // account creation.
      const staleAddress = email("stale-invite");
      const staleInvite = await issueInvite(tenants.a.id, staleAddress);
      await run(tenants.a.id, () =>
        repo.setStatus(staleInvite.userId, "revoked", SYSTEM_PRINCIPAL_ID),
      );
      const stillPending = await run(tenants.a.id, () =>
        repo.listUserTokensForUser(staleInvite.userId),
      );
      expect(stillPending[0]!.status).toBe("pending");
      await expectHttpError(
        invites.accept(
          { token: staleInvite.token, password: PASSWORD },
          undefined,
          META,
        ),
        400,
        "INVALID_USER_TOKEN",
      );

      for (const address of [revokedAddress, staleAddress]) {
        const created = await platform.run((db) =>
          findAccountEmailByNormalized(db, address),
        );
        // Keep teardown complete if a regression recreates the bug before
        // the assertion fails.
        if (created !== undefined) accountIds.push(created.platformUserId);
        expect(created).toBeUndefined();
      }
    },
    T,
  );

  envIt(
    "a used invitation cannot re-converge after the principal is revoked",
    async () => {
      const admin = await tenantAdminPrincipal(
        tenants.a.id,
        email("used-revoker"),
        "used-revoker",
      );
      const address = email("used-revoked");
      const invite = await issueInvite(tenants.a.id, address);
      await invites.accept(
        { token: invite.token, password: PASSWORD },
        undefined,
        META,
      );
      await run(tenants.a.id, () =>
        tenantAuth.setPrincipalStatus(admin, invite.userId, "revoked", META),
      );

      await expectHttpError(
        invites.accept(
          { token: invite.token, password: PASSWORD },
          undefined,
          META,
        ),
        400,
        "INVALID_USER_TOKEN",
      );
    },
    T,
  );

  envIt(
    "a revocation racing invite-account creation leaves an invited Account recoverable by verified-email reset",
    async () => {
      const address = email("racing-invite");
      const invite = await issueInvite(tenants.a.id, address);
      const access = app.get(TenantAccessRepository);
      const original = access.linkInvite.bind(access);
      // The preflight has already passed when `linkInvite` is called. Revoke
      // there to model the cross-store race: catalog Account creation has
      // committed, but the business link has not yet locked the principal.
      const spy = vi
        .spyOn(access, "linkInvite")
        .mockImplementationOnce(async (tenantId, input) => {
          await run(tenants.a.id, () =>
            repo.setStatus(invite.userId, "revoked", SYSTEM_PRINCIPAL_ID),
          );
          return original(tenantId, input);
        });
      try {
        await expectHttpError(
          invites.accept(
            { token: invite.token, password: PASSWORD },
            undefined,
            META,
          ),
          400,
          "INVALID_USER_TOKEN",
        );
      } finally {
        spy.mockRestore();
      }

      const emailRow = await platform.run((db) =>
        findAccountEmailByNormalized(db, address),
      );
      expect(emailRow).toBeDefined();
      accountIds.push(emailRow!.platformUserId);
      const account = await platform.run((db) =>
        findAccountById(db, emailRow!.platformUserId),
      );
      expect(account!.status).toBe("invited");
      await expectHttpError(
        accountAuth.login({ email: address, password: PASSWORD }, META),
        401,
        "INVALID_CREDENTIALS",
      );

      // Verified-email reset recovers the credential WITHOUT activating the
      // Account: possession of the invite-proven mailbox can repair the
      // interrupted first acceptance, but cannot sign in before a valid
      // replacement invitation links the tenant principal.
      const recoveredPassword = "Recovered!Passw0rd42";
      const mailer = app.get<AuthMailer>(AUTH_MAILER);
      const delivered: string[] = [];
      const mailSpy = vi
        .spyOn(mailer, "sendAuthToken")
        .mockImplementation(async (input) => {
          if (input.type === "passwordReset") delivered.push(input.token);
        });
      try {
        await accountTokens.requestPasswordReset(address, META);
      } finally {
        mailSpy.mockRestore();
      }
      expect(delivered).toHaveLength(1);
      const requested = await platform.run((db) =>
        listAccountTokens(db, account!.id, "passwordReset"),
      );
      expect(requested.filter((row) => row.status === "pending")).toHaveLength(
        1,
      );
      await accountTokens.resetPassword(
        { token: delivered[0]!, newPassword: recoveredPassword },
        META,
      );
      // The operator reset seam agrees with the public verified-email path
      // for the interrupted invited Account too.
      const minted = await accountTokens.mintPasswordResetForOperator(address);
      expect(minted?.accountId).toBe(account!.id);
      expect(
        (await platform.run((db) => findAccountById(db, account!.id)))!.status,
      ).toBe("invited");
      await expectHttpError(
        accountAuth.login(
          { email: address, password: recoveredPassword },
          META,
        ),
        401,
        "INVALID_CREDENTIALS",
      );

      const replacement = await issueInvite(tenants.a.id, address);
      const accepted = await invites.accept(
        { token: replacement.token, password: recoveredPassword },
        undefined,
        META,
      );
      expect(accepted).toEqual({
        tenantId: tenants.a.id,
        accountCreated: false,
      });
      expect(
        (await platform.run((db) => findAccountById(db, account!.id)))!.status,
      ).toBe("active");
      const relogin = await accountAuth.login(
        { email: address, password: recoveredPassword },
        META,
      );
      expect(relogin.mfaRequired).toBe(false);
    },
    T,
  );

  envIt(
    "a reactivation blocked behind a committed revocation cannot reverse the terminal state",
    async () => {
      const admin = await tenantAdminPrincipal(
        tenants.a.id,
        email("race-admin"),
        "race",
      );
      const target = await onboard(tenants.a.id, email("race-target"));
      await run(tenants.a.id, () =>
        tenantAuth.setPrincipalStatus(admin, target.userId, "disabled", META),
      );

      let lockReached!: () => void;
      let releaseLock!: () => void;
      const lockReachedPromise = new Promise<void>((resolve) => {
        lockReached = resolve;
      });
      const releaseLockPromise = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
      const blockingRevoke = executor.withTenant(tenants.a.id, async (tx) => {
        await lockUserById(tx, target.userId);
        await setUserStatus(tx, target.userId, "revoked", SYSTEM_PRINCIPAL_ID);
        lockReached();
        await releaseLockPromise;
      });

      await lockReachedPromise;
      const reactivation = run(tenants.a.id, () =>
        tenantAuth.setPrincipalStatus(admin, target.userId, "active", META),
      );
      await new Promise((resolve) => setTimeout(resolve, 25));
      releaseLock();
      await blockingRevoke;

      await expectHttpError(reactivation, 409, "PRINCIPAL_STATUS_INVALID");
      const final = await run(tenants.a.id, () =>
        repo.findUserById(target.userId),
      );
      expect(final!.status).toBe("revoked");
    },
    T,
  );
});

// ── Invite acceptance, reset, reconcile, erasure ──────────────────────

describe("invite accept / reset / reconcile / Account erasure", () => {
  envIt(
    "invite accept: existing Account links (index row written); new person creates an Account; a retry converges",
    async () => {
      const address = email("inv");
      const created = await onboard(tenants.a.id, address);
      const issued = await login(address);
      const linked = await onboard(
        tenants.d.id,
        email("inv-d"),
        await principalOf(issued),
      );
      expect(linked.accountId).toBe(created.accountId);
      const index = await platform.run((db) =>
        listMembershipsForTenant(db, tenants.d.id),
      );
      expect(
        index.some(
          (m) =>
            m.platformUserId === created.accountId &&
            m.businessUserId === linked.userId,
        ),
      ).toBe(true);
      // Retry of the new-person accept: same token + password → no new Account.
      const retry = await invites.accept(
        { token: created.token, password: PASSWORD },
        undefined,
        META,
      );
      expect(retry).toEqual({ tenantId: tenants.a.id, accountCreated: false });
    },
    T,
  );

  envIt(
    "invite acceptance initializes the first default exactly once, never overwrites it, and leaves accounts that already had active membership unpinned",
    async () => {
      const firstAddress = email("pin-first");
      const first = await onboard(tenants.a.id, firstAddress);
      expect(
        (await platform.run((db) => findAccountById(db, first.accountId)))!
          .defaultTenantId,
      ).toBe(tenants.a.id);

      const firstSession = await login(firstAddress);
      const second = await onboard(
        tenants.d.id,
        firstAddress,
        await principalOf(firstSession),
      );
      expect(second.accountId).toBe(first.accountId);
      expect(
        (await platform.run((db) => findAccountById(db, first.accountId)))!
          .defaultTenantId,
      ).toBe(tenants.a.id);

      // A legacy account can have an active principal/membership predating
      // the preference column. Accepting a later invitation is not a data
      // migration: because active membership already existed, no implicit
      // pin is written and NULL remains the honest "no preference" state.
      const legacyAddress = email("pin-legacy");
      const legacyAccount = await insertAccountFixture(legacyAddress);
      await linkMembershipFixture(tenants.a.id, legacyAddress, legacyAccount);
      const legacySession = await login(legacyAddress);
      const later = await onboard(
        tenants.d.id,
        legacyAddress,
        await principalOf(legacySession),
      );
      expect(later.accountId).toBe(legacyAccount);
      expect(
        (await platform.run((db) => findAccountById(db, legacyAccount)))!
          .defaultTenantId,
      ).toBeNull();
    },
    T,
  );

  envIt(
    "password reset resolves the VERIFIED PRIMARY only — a recovery address, verified or not, is never a reset target; consuming revokes sessions",
    async () => {
      const address = email("reset");
      const { accountId } = await onboard(tenants.a.id, address);
      const recovery = email("recovery");
      const emailId = await platform.run(async (db) => {
        const row = await insertAccountEmail(db, {
          platformUserId: accountId,
          email: recovery,
          normalizedEmail: recovery,
          kind: "recovery",
          verifiedAt: null,
        });
        return row.id;
      });
      await accountTokens.requestPasswordReset(recovery, META);
      expect(
        await platform.run((db) =>
          listAccountTokens(db, accountId, "passwordReset"),
        ),
      ).toHaveLength(0);

      // Even a VERIFIED recovery address is never a normal-reset target —
      // recovery-address-based recovery is a separate workflow (V1 gate).
      await platform.run((db) =>
        markAccountEmailVerified(db, emailId, new Date()),
      );
      await accountTokens.requestPasswordReset(recovery, META);
      expect(
        await platform.run((db) =>
          listAccountTokens(db, accountId, "passwordReset"),
        ),
      ).toHaveLength(0);

      // The verified primary resolves; consuming the reset revokes sessions.
      const issued = await login(address);
      const minted = await accountTokens.mintPasswordResetForOperator(address);
      expect(minted?.accountId).toBe(accountId);
      const rows = await platform.run((db) =>
        listAccountTokens(db, accountId, "passwordReset"),
      );
      expect(rows.some((r) => r.targetEmail === address)).toBe(true);
      await accountTokens.resetPassword(
        { token: minted!.token, newPassword: "Reset!Passw0rd2027" },
        META,
      );
      expect(
        await sessions.isLive(
          tokens.parseRefreshToken(issued.refreshToken)!.sessionId,
        ),
      ).toBeUndefined();
    },
    T,
  );

  envIt(
    "the operator reset seam resolves ANY verified address — but delivers nothing to it",
    async () => {
      const address = email("op-pin");
      const recovery = email("op-pin-r");
      const { accountId } = await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      const add = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: recovery, password: PASSWORD },
          META,
        ),
      );
      await accountTokens.verifyEmail(
        tokenOf(add.deliveries, "emailVerify", recovery),
        META,
      );

      // Strict-primary governs the PUBLIC reset form only. The operator
      // seam deliberately resolves any verified address — a trusted
      // operator can locate the account by whichever verified address its
      // owner offers — but nothing is ever delivered to that address:
      // the raw token answers the operator alone, so no access accrues
      // to the recovery mailbox.
      const capture = await captureMail(() =>
        accountTokens.mintPasswordResetForOperator(recovery),
      );
      expect(capture.result?.accountId).toBe(accountId);
      expect(capture.result?.token).not.toBe("");
      expect(
        capture.deliveries.filter((d) => d.type === "passwordReset"),
      ).toHaveLength(0);
      // The minted link is live and account-bound — the operator's
      // out-of-band handoff is the only delivery channel.
      await accountTokens.resetPassword(
        { token: capture.result!.token, newPassword: "Operator!Passw0rd1" },
        META,
      );
      const session = await accountAuth.login(
        { email: address, password: "Operator!Passw0rd1" },
        META,
      );
      expect(session.mfaRequired).toBe(false);
    },
    T,
  );

  envIt(
    "disabled and deleted Accounts stay closed to credential recovery",
    async () => {
      for (const status of ["disabled", "deleted"] as const) {
        const address = email(`reset-${status}`);
        const { accountId } = await onboard(tenants.a.id, address);
        await platform.run((db) => setAccountStatus(db, accountId, status));
        await accountTokens.requestPasswordReset(address, META);
        expect(
          await platform.run((db) =>
            listAccountTokens(db, accountId, "passwordReset"),
          ),
        ).toHaveLength(0);
        await expect(
          accountTokens.mintPasswordResetForOperator(address),
        ).resolves.toBeUndefined();
      }
    },
    T,
  );

  envIt(
    "membership reconcile rebuilds the index from principals — adds missing, fixes drift, deletes orphans",
    async () => {
      const missing = await onboard(tenants.d.id, email("rc-miss"));
      const drifted = await onboard(tenants.d.id, email("rc-drift"));
      const orphanAcct = (await onboard(tenants.a.id, email("rc-orphan")))
        .accountId;
      await platform.run(async (db) => {
        await deleteTenantMembership(db, missing.accountId, tenants.d.id);
        await upsertTenantMembership(db, {
          platformUserId: drifted.accountId,
          tenantId: tenants.d.id,
          businessUserId: drifted.userId,
          status: "disabled",
        });
        await upsertTenantMembership(db, {
          platformUserId: orphanAcct,
          tenantId: tenants.d.id,
          businessUserId: randomUUID(),
          status: "active",
        });
      });
      const reconcile = new MembershipReconcileService(
        app.get(TenantAccessRepository),
        memberships,
        { registerHandler: () => {} } as unknown as JobRunnerService,
      );
      const result = await reconcile.reconcileTenant(tenants.d.id);
      expect(result).toMatchObject({ added: 1, updated: 1, removed: 1 });
      const principals = await app
        .get(TenantAccessRepository)
        .listAccountLinkedPrincipals(tenants.d.id);
      const index = await platform.run((db) =>
        listMembershipsForTenant(db, tenants.d.id),
      );
      const want = principals
        .filter((p) => p.status !== "revoked")
        .map((p) => `${p.accountId}|${p.userId}|${p.status}`)
        .sort();
      const have = index
        .map((m) => `${m.platformUserId}|${m.businessUserId}|${m.status}`)
        .sort();
      expect(have).toEqual(want);
    },
    T,
  );

  envIt(
    "Account erasure tombstones the Account (credentials scrubbed) while the tenant principal is anonymised, never deleted",
    async () => {
      const address = email("erase");
      const { accountId, userId } = await onboard(tenants.a.id, address);
      const client = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
      try {
        await eraseAccountRows(client, accountId, { anonymizeTenants: true });
      } finally {
        await client.end();
      }
      const account = await platform.run((db) =>
        findAccountById(db, accountId),
      );
      expect(account).toMatchObject({
        status: "deleted",
        passwordHash: null,
        totpSecret: null,
        defaultTenantId: null,
        mfaEnabled: false,
        passwordProfileLength: null,
      });
      const principal = await run(tenants.a.id, () =>
        repo.findUserById(userId),
      );
      expect(principal).toMatchObject({
        status: "revoked",
        platformUserId: null,
        email: null,
      });
      await expectHttpError(
        accountAuth.login({ email: address, password: PASSWORD }, META),
        401,
        "INVALID_CREDENTIALS",
      );
    },
    T,
  );

  envIt(
    "an in-flight pin/init write queued behind Account erasure cannot resurrect the scrubbed preference",
    async () => {
      const address = email("erase-pin-race");
      const accountId = await insertAccountFixture(address);
      await linkMembershipFixture(tenants.a.id, address, accountId);
      const blocker = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
      const eraser = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
      const pending: Promise<unknown>[] = [];
      let blockerInTransaction = false;
      let failure: unknown;
      let hasFailure = false;
      try {
        // Serialize the race deterministically: the blocker owns the Account
        // row first; erasure queues for that row; only then do both preference
        // writes queue behind it. Releasing the blocker lets the REAL erasure
        // finish first, so the waiting UPDATEs re-evaluate against the
        // tombstone under READ COMMITTED rather than their stale pre-erasure
        // view.
        await blocker.query("BEGIN");
        blockerInTransaction = true;
        await blocker.query(
          "SELECT id FROM catalog.platform_users WHERE id = $1 FOR UPDATE",
          [accountId],
        );
        const erasePromise = eraseAccountRows(eraser, accountId, {
          anonymizeTenants: true,
        });
        pending.push(erasePromise);
        await waitForLockWaiters(blocker, 1);

        const pinErrorPromise = accountAuth
          .pinDefaultTenant(accountId, tenants.a.id)
          .catch((error: unknown) => error);
        const initPromise = platform.run((db) =>
          setAccountDefaultTenantIfNull(db, accountId, tenants.a.id),
        );
        pending.push(pinErrorPromise, initPromise);
        await waitForLockWaiters(blocker, 3);

        await blocker.query("COMMIT");
        blockerInTransaction = false;
        await erasePromise;
        const pinError = await pinErrorPromise;
        expect(pinError).toBeInstanceOf(HttpException);
        expect((pinError as HttpException).getStatus()).toBe(401);
        expect(errorCode(pinError)).toBe("UNAUTHENTICATED");
        await expect(initPromise).resolves.toBe(false);

        const account = await platform.run((db) =>
          findAccountById(db, accountId),
        );
        expect(account).toMatchObject({
          status: "deleted",
          defaultTenantId: null,
        });
      } catch (error) {
        hasFailure = true;
        failure = error;
      } finally {
        // Even a checkpoint failure must release the holder and let every
        // queued writer settle before either client closes; closing a blocked
        // erasure client would otherwise surface as a noisy secondary
        // rejection rather than the race proof's real failure.
        if (blockerInTransaction) {
          await blocker.query("ROLLBACK").catch(() => {});
        }
        await Promise.allSettled(pending);
        await blocker.end().catch(() => {});
        await eraser.end().catch(() => {});
      }
      if (hasFailure) throw failure;
    },
    T,
  );
});

/** The enrolled TOTP seed of an Account — decrypted through the real
 *  platform DEK (spec-only helper for step-up). */
async function mfaSecretOf(accountId: string): Promise<Buffer> {
  const account = await platform.run((db) => findAccountById(db, accountId));
  const { PlatformDekService } =
    await import("./catalog/crypto/platform-dek.service.js");
  const plain = await app.get(PlatformDekService).decryptField({
    purpose: "account-mfa",
    field: "platform_users.totp_secret",
    accountId,
    ciphertext: account!.totpSecret!,
  });
  return base32Decode(plain);
}

// ── Account email change + recovery (adr/0008 — PR-D) ───────────────

/**
 * Captures AUTH_MAILER deliveries for the duration of `fn` — the
 * delivery seam is how the tests observe which token went to which
 * address without ever touching raw rows' hashes.
 */
async function captureMail<T>(
  fn: () => Promise<T>,
  opts: { deliverable?: boolean } = {},
): Promise<{
  result: T;
  deliveries: AuthMailerInput[];
}> {
  const mailer = app.get<AuthMailer>(AUTH_MAILER);
  const deliveries: AuthMailerInput[] = [];
  const spy = vi
    .spyOn(mailer, "sendAuthToken")
    .mockImplementation(async (input) => {
      deliveries.push(input);
    });
  // The injected seam is the Noop — honest about its incapability — but
  // the tests exercise the flows AS IF delivery existed: capturing the
  // handoff is the point. The gate test overrides with deliverable:false.
  const capability = vi
    .spyOn(mailer, "canDeliver")
    .mockReturnValue(opts.deliverable ?? true);
  try {
    const result = await fn();
    return { result, deliveries };
  } finally {
    spy.mockRestore();
    capability.mockRestore();
  }
}

function tokenOf(
  deliveries: AuthMailerInput[],
  type: AuthMailerInput["type"],
  to: string,
): string {
  const hit = deliveries.find((d) => d.type === type && d.to === to);
  expect(hit, `expected a ${type} delivery to ${to}`).toBeDefined();
  return "token" in hit! ? hit.token : "";
}

describe("Account email change + recovery (adr/0008 — PR-D)", () => {
  envIt(
    "email change happy path: verify link to the NEW address, tokenless notices to the OLD; completion moves sign-in and kills every session",
    async () => {
      const oldAddress = email("ec-old");
      const newAddress = email("ec-new");
      await onboard(tenants.a.id, oldAddress);
      const issued = await login(oldAddress);
      const principal = await principalOf(issued);

      const { deliveries } = await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: newAddress, password: PASSWORD },
          META,
        ),
      );
      const verifyToken = tokenOf(deliveries, "emailChange", newAddress);
      expect(verifyToken).not.toBe("");
      // The request-time notice to the current address is informational
      // only — it exists, and it carries NO token anyone could act on.
      const requested = deliveries.find(
        (d) => d.type === "emailChangeRequestedNotice" && d.to === oldAddress,
      );
      expect(requested).toBeDefined();
      expect("token" in requested!).toBe(false);
      // No reversal token is minted anywhere — the type no longer exists
      // in issuance.
      expect(
        await platform.run((db) =>
          listAccountTokens(db, principal.accountId, "emailChangeRevoke"),
        ),
      ).toHaveLength(0);
      // Nothing changed yet — the primary is the old address until confirm.
      await login(oldAddress);
      await expectHttpError(
        accountAuth.login({ email: newAddress, password: PASSWORD }, META),
        401,
        "INVALID_CREDENTIALS",
      );

      const completion = await captureMail(() =>
        accountEmails.confirmEmailChange(verifyToken, META),
      );

      // The completed change is credential-grade: every pre-existing
      // platform session dies with it.
      expect(
        await sessions.isLive(
          tokens.parseRefreshToken(issued.refreshToken)!.sessionId,
        ),
      ).toBeUndefined();
      // The completion notice to the previous address is tokenless too.
      const completedNotice = completion.deliveries.find(
        (d) => d.type === "emailChangeCompletedNotice" && d.to === oldAddress,
      );
      expect(completedNotice).toBeDefined();
      expect("token" in completedNotice!).toBe(false);

      // New address signs in; the old one is indistinguishable from unknown.
      const moved = await accountAuth.login(
        { email: newAddress, password: PASSWORD },
        META,
      );
      expect(moved.mfaRequired).toBe(false);
      await expectHttpError(
        accountAuth.login({ email: oldAddress, password: PASSWORD }, META),
        401,
        "INVALID_CREDENTIALS",
      );
      // The token is single-use.
      await expectHttpError(
        accountEmails.confirmEmailChange(verifyToken, META),
        400,
        "INVALID_USER_TOKEN",
      );
    },
    T,
  );

  envIt(
    "re-authentication failure (bad password, bad TOTP) leaves the primary unchanged",
    async () => {
      const address = email("ec-reauth");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      await expectHttpError(
        accountEmails.requestEmailChange(
          principal,
          { newEmail: email("ec-target"), password: "Wrong!Passw0rd1" },
          META,
        ),
        401,
        "INVALID_CREDENTIALS",
      );

      // Enroll MFA — a fresh factor proof is now required as well.
      const { secret } = await enrollMfa(principal);
      const good = totpCode(secret, Date.now());
      const wrong = good === "000000" ? "000001" : "000000";
      await expectHttpError(
        accountEmails.requestEmailChange(
          principal,
          {
            newEmail: email("ec-target"),
            password: PASSWORD,
            code: wrong,
          },
          META,
        ),
        401,
        "MFA_FAILED",
      );
      // No pending verification token exists after the failures.
      expect(
        await platform.run((db) =>
          listAccountTokens(db, principal.accountId, "emailChange"),
        ),
      ).toHaveLength(0);
      // The correct factor + password passes.
      await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          {
            newEmail: email("ec-target"),
            password: PASSWORD,
            code: totpCode(secret, Date.now()),
          },
          META,
        ),
      );
      const rows = await platform.run((db) =>
        listAccountTokens(db, principal.accountId, "emailChange"),
      );
      expect(rows.filter((r) => r.status === "pending")).toHaveLength(1);
      // And the primary never moved (the Account is MFA-enrolled now,
      // so the row check is the honest read — a plain login would gate).
      const emails = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      expect(emails.find((e) => e.kind === "primary")!.normalizedEmail).toBe(
        address,
      );
    },
    T,
  );

  envIt(
    "the global namespace rejects an address used as another Account's primary OR recovery",
    async () => {
      const mine = email("ec-ns-mine");
      await onboard(tenants.a.id, mine);
      const issued = await login(mine);
      const principal = await principalOf(issued);

      const otherPrimary = email("ec-ns-other");
      const { accountId: otherId } = await onboard(tenants.a.id, otherPrimary);
      const otherRecovery = email("ec-ns-rec");
      await platform.run((db) =>
        insertAccountEmail(db, {
          platformUserId: otherId,
          email: otherRecovery,
          normalizedEmail: otherRecovery,
          kind: "recovery",
          verifiedAt: null,
        }),
      );

      // Another Account's primary.
      await expectHttpError(
        accountEmails.requestEmailChange(
          principal,
          { newEmail: otherPrimary, password: PASSWORD },
          META,
        ),
        409,
        "USER_EXISTS",
      );
      // Another Account's UNVERIFIED recovery — the namespace covers every
      // row, not just verified ones.
      await expectHttpError(
        accountEmails.requestEmailChange(
          principal,
          { newEmail: otherRecovery, password: PASSWORD },
          META,
        ),
        409,
        "USER_EXISTS",
      );
      // Own current primary — a no-op change is validation noise, not a
      // namespace conflict.
      await expectHttpError(
        accountEmails.requestEmailChange(
          principal,
          { newEmail: mine, password: PASSWORD },
          META,
        ),
        422,
        "VALIDATION_FAILED",
      );
      // Nothing was minted.
      expect(
        await platform.run((db) =>
          listAccountTokens(db, principal.accountId, "emailChange"),
        ),
      ).toHaveLength(0);
    },
    T,
  );

  envIt(
    "re-issue retires the superseded verification link — only the latest intent can complete",
    async () => {
      const address = email("ec-reissue");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      const first = await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: email("ec-first"), password: PASSWORD },
          META,
        ),
      );
      const firstVerify = tokenOf(
        first.deliveries,
        "emailChange",
        first.deliveries.find((d) => d.type === "emailChange")!.to,
      );
      await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: email("ec-second"), password: PASSWORD },
          META,
        ),
      );
      // Verification links: exactly one pending — the first request's died.
      const verifyRows = await platform.run((db) =>
        listAccountTokens(db, principal.accountId, "emailChange"),
      );
      expect(verifyRows.filter((r) => r.status === "pending")).toHaveLength(1);
      expect(verifyRows.filter((r) => r.status === "revoked")).toHaveLength(1);
      // The superseded link cannot complete.
      await expectHttpError(
        accountEmails.confirmEmailChange(firstVerify, META),
        400,
        "INVALID_USER_TOKEN",
      );
    },
    T,
  );

  envIt(
    "recovery add starts unverified and verifies through the ordinary flow — but is NEVER a password-reset target, verified or not",
    async () => {
      const address = email("rec-main");
      const recovery = email("rec-backup");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      const { deliveries } = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: recovery, password: PASSWORD },
          META,
        ),
      );
      // Verification link to the RECOVERY address; notice to the PRIMARY.
      const verifyToken = tokenOf(deliveries, "emailVerify", recovery);
      expect(
        deliveries.some(
          (d) => d.type === "recoveryEmailNotice" && d.to === address,
        ),
      ).toBe(true);
      // The row exists, unverified.
      let rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      const row = rows.find((e) => e.kind === "recovery");
      expect(row?.normalizedEmail).toBe(recovery);
      expect(row?.verifiedAt).toBeNull();

      // Unverified: reset resolves no token for the recovery address.
      await accountTokens.requestPasswordReset(recovery, META);
      expect(
        await platform.run((db) =>
          listAccountTokens(db, principal.accountId, "passwordReset"),
        ),
      ).toHaveLength(0);

      // Verify through the ordinary emailVerify consumer — it resolves
      // any address row, primary or recovery.
      await accountTokens.verifyEmail(verifyToken, META);
      rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      expect(
        rows.find((e) => e.kind === "recovery")?.verifiedAt,
      ).not.toBeNull();

      // Even VERIFIED, the recovery address is never a normal-reset
      // target — strict sign-in-only routing; recovery-address-based
      // recovery is a separate workflow (V1 gate).
      await accountTokens.requestPasswordReset(recovery, META);
      expect(
        await platform.run((db) =>
          listAccountTokens(db, principal.accountId, "passwordReset"),
        ),
      ).toHaveLength(0);
    },
    T,
  );

  envIt(
    "recovery replace and remove notify the primary address; removal retires outstanding verification links",
    async () => {
      const address = email("rec-notify");
      const first = email("rec-first");
      const second = email("rec-second");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      await accountEmails.setRecoveryEmail(
        principal,
        { email: first, password: PASSWORD },
        META,
      );
      // Replace — the primary is notified and the new row restarts
      // unverified.
      const replaceCapture = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: second, password: PASSWORD },
          META,
        ),
      );
      expect(
        replaceCapture.deliveries.some(
          (d) => d.type === "recoveryEmailNotice" && d.to === address,
        ),
      ).toBe(true);
      tokenOf(replaceCapture.deliveries, "emailVerify", second);
      const rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      const recoveryRows = rows.filter((e) => e.kind === "recovery");
      expect(recoveryRows).toHaveLength(1);
      expect(recoveryRows[0]!.normalizedEmail).toBe(second);
      expect(recoveryRows[0]!.verifiedAt).toBeNull();

      // Remove — the primary is notified again and the row is gone.
      const removeCapture = await captureMail(() =>
        accountEmails.removeRecoveryEmail(
          principal,
          { password: PASSWORD },
          META,
        ),
      );
      expect(
        removeCapture.deliveries.some(
          (d) => d.type === "recoveryEmailNotice" && d.to === address,
        ),
      ).toBe(true);
      const after = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      expect(after.some((e) => e.kind === "recovery")).toBe(false);
    },
    T,
  );

  envIt(
    "recovery management re-authenticates — bad password adds nothing",
    async () => {
      const address = email("rec-reauth");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      await expectHttpError(
        accountEmails.setRecoveryEmail(
          principal,
          { email: email("rec-x"), password: "Wrong!Passw0rd1" },
          META,
        ),
        401,
        "INVALID_CREDENTIALS",
      );
      await expectHttpError(
        accountEmails.removeRecoveryEmail(
          principal,
          { password: "Wrong!Passw0rd1" },
          META,
        ),
        401,
        "INVALID_CREDENTIALS",
      );
      expect(
        (await platform.run((db) => listAccountEmails(db, principal.accountId)))
          .length,
      ).toBe(1);
    },
    T,
  );

  envIt(
    "password reset retires an outstanding email-change verification authorized under the old credential",
    async () => {
      const address = email("ec-reset");
      const target = email("ec-reset-target");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      const changeCapture = await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: target, password: PASSWORD },
          META,
        ),
      );
      const verifyToken = tokenOf(
        changeCapture.deliveries,
        "emailChange",
        target,
      );

      // The victim recovers the account through the verified primary —
      // before the attacker-held verification link is ever confirmed.
      const resetCapture = await captureMail(() =>
        accountTokens.requestPasswordReset(address, META),
      );
      await accountTokens.resetPassword(
        {
          token: tokenOf(resetCapture.deliveries, "passwordReset", address),
          newPassword: "Recovered!Passw0rd7",
        },
        META,
      );

      // The link was authorized under the OLD credential — it died with it,
      // exactly like the sessions. Confirming now must not move sign-in and
      // future resets to the link holder's address.
      await expectHttpError(
        accountEmails.confirmEmailChange(verifyToken, META),
        400,
        "INVALID_USER_TOKEN",
      );
      const emails = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      expect(emails.find((e) => e.kind === "primary")!.normalizedEmail).toBe(
        address,
      );
    },
    T,
  );

  envIt(
    "a rejected edit does not burn the recovery code — the same code succeeds on the corrected retry, once",
    async () => {
      const address = email("ec-burn");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);
      const { recoveryCodes } = await enrollMfa(principal);
      const code = recoveryCodes[0]!;

      // Correct password + correct recovery code, but the target is the
      // account's own current primary — validation rejects the write.
      await expectHttpError(
        accountEmails.requestEmailChange(
          principal,
          { newEmail: address, password: PASSWORD, recoveryCode: code },
          META,
        ),
        422,
        "VALIDATION_FAILED",
      );
      // The consumption rolled back with the rejected write — every code
      // is still unused.
      expect(
        await platform.run((db) =>
          listUnusedMfaRecoveryCodes(db, principal.accountId),
        ),
      ).toHaveLength(recoveryCodes.length);

      // The same code works on the corrected retry…
      await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          {
            newEmail: email("ec-burn-target"),
            password: PASSWORD,
            recoveryCode: code,
          },
          META,
        ),
      );
      // …and is now genuinely consumed — a second use fails.
      expect(
        await platform.run((db) =>
          listUnusedMfaRecoveryCodes(db, principal.accountId),
        ),
      ).toHaveLength(recoveryCodes.length - 1);
      await expectHttpError(
        accountEmails.requestEmailChange(
          principal,
          {
            newEmail: email("ec-burn-other"),
            password: PASSWORD,
            recoveryCode: code,
          },
          META,
        ),
        401,
        "MFA_FAILED",
      );
    },
    T,
  );

  envIt(
    "re-auth and password-change password failures feed the account-wide soft lock; success resets it",
    async () => {
      const address = email("ec-lockout");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      // Seed the account just below the account-wide threshold (50 by
      // default) — one more bad password check crosses it.
      await platform.run((db) =>
        updateAccountLoginState(db, principal.accountId, {
          failedLoginAttempts: 49,
        }),
      );
      await expectHttpError(
        accountEmails.requestEmailChange(
          principal,
          { newEmail: email("ec-lockout-x"), password: "Wrong!Passw0rd1" },
          META,
        ),
        401,
        "INVALID_CREDENTIALS",
      );
      const lockedRow = await platform.run((db) =>
        findAccountById(db, principal.accountId),
      );
      expect(lockedRow!.lockedUntil).not.toBeNull();
      expect(lockedRow!.failedLoginAttempts).toBe(0);

      // While the lock lives the correct password is refused too — the
      // re-auth routes are not a password-check oracle outside the lockout.
      await expectHttpError(
        accountEmails.requestEmailChange(
          principal,
          { newEmail: email("ec-lockout-x"), password: PASSWORD },
          META,
        ),
        401,
        "INVALID_CREDENTIALS",
      );
      // changePassword consults the same lock — the pre-existing oracle
      // the review flagged is closed as well.
      await expectHttpError(
        accountAuth.changePassword(
          principal,
          { currentPassword: PASSWORD, newPassword: "Another!Passw0rd5" },
          META,
        ),
        401,
        "INVALID_CREDENTIALS",
      );

      // Lock expired/cleared — a successful re-auth resets the counter,
      // mirroring the login path.
      await platform.run((db) =>
        updateAccountLoginState(db, principal.accountId, {
          lockedUntil: null,
          failedLoginAttempts: 5,
        }),
      );
      await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: email("ec-lockout-y"), password: PASSWORD },
          META,
        ),
      );
      const resetRow = await platform.run((db) =>
        findAccountById(db, principal.accountId),
      );
      expect(resetRow!.failedLoginAttempts).toBe(0);
      expect(resetRow!.lockedUntil).toBeNull();
    },
    T,
  );

  envIt(
    "accountView hides the pending change once the confirmation window lapses",
    async () => {
      const address = email("ec-pendexp");
      const target = email("ec-pendexp-t");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);
      await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: target, password: PASSWORD },
          META,
        ),
      );
      const account = (await platform.run((db) =>
        findAccountById(db, principal.accountId),
      ))!;
      expect((await accountAuth.accountView(account)).pendingPrimaryEmail).toBe(
        target,
      );
      // Past the 24h confirmation window the link is dead weight — the
      // surface must not keep directing the user at it.
      vi.useFakeTimers();
      try {
        vi.setSystemTime(Date.now() + 25 * 3_600_000);
        expect(
          (await accountAuth.accountView(account)).pendingPrimaryEmail,
        ).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
    T,
  );

  envIt(
    "replacing an unverified recovery address retires the former mailbox's verification link",
    async () => {
      const address = email("rec-super");
      const former = email("rec-super-x");
      const replacement = email("rec-super-y");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      // Add recovery X — it stays unverified; the verification link to its
      // mailbox is outstanding.
      const add = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: former, password: PASSWORD },
          META,
        ),
      );
      const formerVerify = tokenOf(add.deliveries, "emailVerify", former);
      expect(formerVerify).not.toBe("");

      // Replace X with Y directly (no verified row in place). The former
      // link's target now matches NO row — unswept, the staged-replacement
      // consumer would install X as the VERIFIED recovery and hand a
      // mailbox the user just left their reset authority.
      await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: replacement, password: PASSWORD },
          META,
        ),
      );

      await expectHttpError(
        accountTokens.verifyEmail(formerVerify, META),
        400,
        "INVALID_USER_TOKEN",
      );
      const rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      const recovery = rows.find((e) => e.kind === "recovery");
      expect(recovery?.normalizedEmail).toBe(replacement);
      expect(recovery?.verifiedAt).toBeNull();
      expect(rows.some((e) => e.normalizedEmail === former)).toBe(false);
    },
    T,
  );

  envIt(
    "a reset link minted to the old address dies when the email change completes — it cannot retake the account",
    async () => {
      const oldAddress = email("reset-flee-old");
      const newAddress = email("reset-flee-new");
      await onboard(tenants.a.id, oldAddress);
      const issued = await login(oldAddress);
      const principal = await principalOf(issued);

      // A reset link rides the compromised mailbox — minted before the
      // victim escapes. (Anyone can mint one; the request is public.)
      const resetCapture = await captureMail(() =>
        accountTokens.requestPasswordReset(oldAddress, META),
      );
      const staleToken = tokenOf(
        resetCapture.deliveries,
        "passwordReset",
        oldAddress,
      );

      // The victim moves their sign-in to a safe mailbox.
      const change = await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: newAddress, password: PASSWORD },
          META,
        ),
      );
      await accountEmails.confirmEmailChange(
        tokenOf(change.deliveries, "emailChange", newAddress),
        META,
      );

      // The stale link in the abandoned mailbox must be dead — it was a
      // credential-minting bearer instrument aimed at exactly the mailbox
      // the victim escaped.
      await expectHttpError(
        accountTokens.resetPassword(
          { token: staleToken, newPassword: "Attacker!Passw0rd1" },
          META,
        ),
        400,
        "INVALID_USER_TOKEN",
      );
      const row = await platform.run((db) =>
        findAccountTokenByHash(db, tokens.hashToken(staleToken)),
      );
      expect(row?.status).toBe("revoked");
      expect(issued.refreshToken).not.toBe("");
    },
    T,
  );

  envIt(
    "a staged recovery replacement survives a sign-in email change — the confirm sweep is scoped to the retired address only",
    async () => {
      const address = email("scoped-owner");
      const newSignin = email("scoped-owner-new");
      const backup = email("scoped-backup");
      const newBackup = email("scoped-backup-new");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      // Verified recovery row, then a staged replacement in flight.
      const add = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: backup, password: PASSWORD },
          META,
        ),
      );
      await accountTokens.verifyEmail(
        tokenOf(add.deliveries, "emailVerify", backup),
        META,
      );
      const replace = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: newBackup, password: PASSWORD },
          META,
        ),
      );
      const stagedToken = tokenOf(replace.deliveries, "emailVerify", newBackup);

      // The user moves their sign-in elsewhere — nothing about the two
      // flows touches the same address.
      const change = await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: newSignin, password: PASSWORD },
          META,
        ),
      );
      await accountEmails.confirmEmailChange(
        tokenOf(change.deliveries, "emailChange", newSignin),
        META,
      );

      // The staged replacement is legitimate in-flight state: its link
      // still verifies and completes the atomic swap.
      await accountTokens.verifyEmail(stagedToken, META);
      const rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      const recoveryRows = rows.filter((e) => e.kind === "recovery");
      expect(recoveryRows).toHaveLength(1);
      expect(recoveryRows[0]!.normalizedEmail).toBe(newBackup);
      expect(recoveryRows[0]!.verifiedAt).not.toBeNull();
    },
    T,
  );

  envIt(
    "an email-change token whose target became occupied after issuance dies constant-shape — the primary never moves",
    async () => {
      const address = email("conflict-owner");
      const contested = email("conflict-target");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      // Request the move while the target is free — a pending change
      // stages no row, so it does not reserve the namespace.
      const change = await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: contested, password: PASSWORD },
          META,
        ),
      );
      const changeToken = tokenOf(change.deliveries, "emailChange", contested);

      // A competing account takes the address first.
      await onboard(tenants.a.id, contested);

      // Constant-shape rejection; the token row is revoked — never
      // replayable — and the primary stays exactly where it was.
      await expectHttpError(
        accountEmails.confirmEmailChange(changeToken, META),
        400,
        "INVALID_USER_TOKEN",
      );
      const row = await platform.run((db) =>
        findAccountTokenByHash(db, tokens.hashToken(changeToken)),
      );
      expect(row?.status).toBe("revoked");
      const rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      expect(rows.find((e) => e.kind === "primary")?.normalizedEmail).toBe(
        address,
      );
      await login(address); // old credentials still good — nothing moved
    },
    T,
  );

  envIt(
    "completing a password reset retires every other outstanding reset link",
    async () => {
      const address = email("reset-sweep");
      const { accountId } = await onboard(tenants.a.id, address);
      await login(address);

      // Strict sign-in-only routing means the public flow can never hold
      // two live links at once (re-issue retires the same-target pending,
      // an email change retires all). The sweep inside applyCredential is
      // the invariant underneath — proven white-box: two live links exist
      // (a future recovery workflow could mint cross-target ones), one is
      // completed, the other must die.
      const rawSafe = tokens.mintOpaqueToken();
      const rawStale = tokens.mintOpaqueToken();
      const expires = new Date(Date.now() + 30 * 60_000);
      await platform.run(async (db) => {
        for (const raw of [rawSafe, rawStale]) {
          await insertAccountToken(db, {
            platformUserId: accountId,
            type: "passwordReset",
            targetEmail: address,
            tokenHash: tokens.hashToken(raw),
            expiresAt: expires,
          });
        }
      });

      await accountTokens.resetPassword(
        { token: rawSafe, newPassword: "Recovered!Passw0rd9" },
        META,
      );

      await expectHttpError(
        accountTokens.resetPassword(
          { token: rawStale, newPassword: "Attacker!Passw0rd1" },
          META,
        ),
        400,
        "INVALID_USER_TOKEN",
      );
      const row = await platform.run((db) =>
        findAccountTokenByHash(db, tokens.hashToken(rawStale)),
      );
      expect(row?.status).toBe("revoked");
      const session = await accountAuth.login(
        { email: address, password: "Recovered!Passw0rd9" },
        META,
      );
      expect(session.mfaRequired).toBe(false);
    },
    T,
  );

  envIt(
    "a staged replacement whose target is claimed elsewhere dies on the failed click — it cannot complete later",
    async () => {
      const address = email("rec-conflict");
      const first = email("rec-conflict-old");
      const staged = email("rec-conflict-new");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      // Verified recovery row, then a staged replacement.
      const add = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: first, password: PASSWORD },
          META,
        ),
      );
      await accountTokens.verifyEmail(
        tokenOf(add.deliveries, "emailVerify", first),
        META,
      );
      const replace = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: staged, password: PASSWORD },
          META,
        ),
      );
      const stagedToken = tokenOf(replace.deliveries, "emailVerify", staged);

      // Another account claims the staged address before the click.
      await onboard(tenants.a.id, staged);

      // The click fails with the invalid-token shape — and the link must
      // be DEAD afterwards, not lying in wait for the address to be freed.
      await expectHttpError(
        accountTokens.verifyEmail(stagedToken, META),
        400,
        "INVALID_USER_TOKEN",
      );
      const row = await platform.run((db) =>
        findAccountTokenByHash(db, tokens.hashToken(stagedToken)),
      );
      expect(row?.status).toBe("revoked");
      const account = (await platform.run((db) =>
        findAccountById(db, principal.accountId),
      ))!;
      const view = await accountAuth.accountView(account);
      expect(view.pendingRecoveryEmail).toBeNull();
      // The verified row is untouched — the working reset path survives.
      expect(view.recoveryEmail).toBe(first);
    },
    T,
  );

  envIt(
    "concurrent reset reissue and confirmation never produce a database error — the loser is a superseded link",
    async () => {
      const address = email("reset-race");
      await onboard(tenants.a.id, address);
      await login(address);

      // Issuance (revoke-pending + insert) and confirmation (consume) lock
      // the same account/token rows from opposite ends; run overlapping
      // pairs repeatedly — every outcome must be a clean business result.
      let password = PASSWORD;
      for (let round = 0; round < 5; round += 1) {
        const capture = await captureMail(() =>
          accountTokens.requestPasswordReset(address, META),
        );
        const link = tokenOf(capture.deliveries, "passwordReset", address);
        const nextPassword = `Raced!Passw0rd${round}`;
        const [confirmResult, reissueResult] = await Promise.allSettled([
          accountTokens.resetPassword(
            { token: link, newPassword: nextPassword },
            META,
          ),
          captureMail(() => accountTokens.requestPasswordReset(address, META)),
        ]);
        // No 500-class failure: the only acceptable rejection is the
        // constant-shape invalid-token of a superseded link.
        for (const result of [confirmResult, reissueResult]) {
          if (result.status === "rejected") {
            expect(result.reason).toBeInstanceOf(HttpException);
            expect((result.reason as HttpException).getStatus()).toBe(400);
          }
        }
        if (confirmResult.status === "fulfilled") password = nextPassword;
        // The account is sane either way — the current password signs in.
        const session = await accountAuth.login(
          { email: address, password },
          META,
        );
        expect(session.mfaRequired).toBe(false);
      }
    },
    T,
  );

  envIt(
    "password change retires an outstanding email-change verification, exactly like reset does",
    async () => {
      const address = email("ec-pwchange");
      const target = email("ec-pwchange-t");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      const changeCapture = await captureMail(() =>
        accountEmails.requestEmailChange(
          principal,
          { newEmail: target, password: PASSWORD },
          META,
        ),
      );
      const verifyToken = tokenOf(
        changeCapture.deliveries,
        "emailChange",
        target,
      );

      await accountAuth.changePassword(
        principal,
        { currentPassword: PASSWORD, newPassword: "Rotated!Passw0rd3" },
        META,
      );

      // The confirmation was authorized under the OLD password — it dies
      // with the credential instead of redirecting future resets.
      await expectHttpError(
        accountEmails.confirmEmailChange(verifyToken, META),
        400,
        "INVALID_USER_TOKEN",
      );
      const emails = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      expect(emails.find((e) => e.kind === "primary")!.normalizedEmail).toBe(
        address,
      );
    },
    T,
  );

  envIt(
    "re-authentication inside the write transaction never acquires a second pool connection",
    async () => {
      // The pool-starvation regression test: while ANY transaction is open,
      // a read that checks out ANOTHER pooled connection is the deadlock
      // pattern — enough overlapping edits and every slot is owned by a tx
      // waiting on a read no free connection can serve. Instrument the
      // executor: an authenticator-protected edit (the deepest nesting —
      // policy lookup + DEK key lookup + recovery-code tables) must perform
      // ZERO pool reads while its write transaction is open.
      const address = email("pool-mfa");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);
      const { secret } = await enrollMfa(principal);

      let openTx = 0;
      let nestedPoolReads = 0;
      const instrumented = platform as unknown as {
        run: (fn: never) => Promise<unknown>;
        transaction: (fn: never) => Promise<unknown>;
      };
      const origRun = instrumented.run;
      const origTx = instrumented.transaction;
      instrumented.run = async (fn) => {
        if (openTx > 0) nestedPoolReads += 1;
        return origRun(fn);
      };
      instrumented.transaction = async (fn) => {
        openTx += 1;
        try {
          return await origTx(fn);
        } finally {
          openTx -= 1;
        }
      };
      try {
        await captureMail(() =>
          accountEmails.setRecoveryEmail(
            principal,
            {
              email: email("pool-mfa-rec"),
              password: PASSWORD,
              code: totpCode(secret, Date.now()),
            },
            META,
          ),
        );
      } finally {
        instrumented.run = origRun;
        instrumented.transaction = origTx;
      }
      expect(nestedPoolReads).toBe(0);
    },
    T,
  );

  envIt(
    "replacing a VERIFIED recovery row stages the replacement — the working verified method survives until verification, then swaps atomically",
    async () => {
      const address = email("rec-stage");
      const first = email("rec-stage-old");
      const second = email("rec-stage-new");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      // Establish a VERIFIED recovery row.
      const add = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: first, password: PASSWORD },
          META,
        ),
      );
      await accountTokens.verifyEmail(
        tokenOf(add.deliveries, "emailVerify", first),
        META,
      );

      // Replace it — the verified row must survive untouched; the only
      // artifact is the staged verification link to the new address.
      const replace = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: second, password: PASSWORD },
          META,
        ),
      );
      const stagedToken = tokenOf(replace.deliveries, "emailVerify", second);
      let rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      const recovery = rows.find((e) => e.kind === "recovery");
      expect(recovery?.normalizedEmail).toBe(first);
      expect(recovery?.verifiedAt).not.toBeNull();
      expect(rows.some((e) => e.normalizedEmail === second)).toBe(false);

      // The view surfaces the pending replacement without disturbing the
      // effective one.
      const account = (await platform.run((db) =>
        findAccountById(db, principal.accountId),
      ))!;
      const view = await accountAuth.accountView(account);
      expect(view.recoveryEmail).toBe(first);
      expect(view.pendingRecoveryEmail).toBe(second);

      // Verify — the swap is atomic: the new row exists already verified,
      // the old one is gone, the verified method moves with it.
      await accountTokens.verifyEmail(stagedToken, META);
      rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      const recoveryRows = rows.filter((e) => e.kind === "recovery");
      expect(recoveryRows).toHaveLength(1);
      expect(recoveryRows[0]!.normalizedEmail).toBe(second);
      expect(recoveryRows[0]!.verifiedAt).not.toBeNull();
      const afterView = await accountAuth.accountView(account);
      expect(afterView.recoveryEmail).toBe(second);
      expect(afterView.pendingRecoveryEmail).toBeNull();
    },
    T,
  );

  envIt(
    "replacing a verified recovery row is refused when verification delivery is unavailable — the row survives",
    async () => {
      const address = email("rec-gate");
      const first = email("rec-gate-old");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      const add = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: first, password: PASSWORD },
          META,
        ),
      );
      await accountTokens.verifyEmail(
        tokenOf(add.deliveries, "emailVerify", first),
        META,
      );

      // The Noop seam is honest about its incapability — a replacement
      // whose verification could never complete must be refused, not
      // silently staged into a lie.
      await captureMail(
        async () => {
          await expectHttpError(
            accountEmails.setRecoveryEmail(
              principal,
              { email: email("rec-gate-new"), password: PASSWORD },
              META,
            ),
            422,
            "VALIDATION_FAILED",
          );
        },
        { deliverable: false },
      );
      const rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      const recovery = rows.find((e) => e.kind === "recovery");
      expect(recovery?.normalizedEmail).toBe(first);
      expect(recovery?.verifiedAt).not.toBeNull();
    },
    T,
  );

  envIt(
    "removing recovery retires the staged replacement link — the stale click recreates nothing",
    async () => {
      const address = email("rec-rmstage");
      const first = email("rec-rmstage-old");
      const second = email("rec-rmstage-new");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      const add = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: first, password: PASSWORD },
          META,
        ),
      );
      await accountTokens.verifyEmail(
        tokenOf(add.deliveries, "emailVerify", first),
        META,
      );
      const replace = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: second, password: PASSWORD },
          META,
        ),
      );
      const stagedToken = tokenOf(replace.deliveries, "emailVerify", second);

      await accountEmails.removeRecoveryEmail(
        principal,
        { password: PASSWORD },
        META,
      );

      // The staged link died with the removal — clicking it recreates no
      // row the user just said they did not want.
      await expectHttpError(
        accountTokens.verifyEmail(stagedToken, META),
        400,
        "INVALID_USER_TOKEN",
      );
      const rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      expect(rows.some((e) => e.kind === "recovery")).toBe(false);
      expect(rows.some((e) => e.normalizedEmail === second)).toBe(false);
    },
    T,
  );

  envIt(
    "re-requesting a replacement retires the older staged link — only the latest intent can complete",
    async () => {
      const address = email("rec-restage");
      const first = email("rec-restage-old");
      const x = email("rec-restage-x");
      const y = email("rec-restage-y");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const principal = await principalOf(issued);

      const add = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: first, password: PASSWORD },
          META,
        ),
      );
      await accountTokens.verifyEmail(
        tokenOf(add.deliveries, "emailVerify", first),
        META,
      );

      const stageX = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: x, password: PASSWORD },
          META,
        ),
      );
      const tokenX = tokenOf(stageX.deliveries, "emailVerify", x);
      const stageY = await captureMail(() =>
        accountEmails.setRecoveryEmail(
          principal,
          { email: y, password: PASSWORD },
          META,
        ),
      );
      const tokenY = tokenOf(stageY.deliveries, "emailVerify", y);

      // The older staged link is dead; only the latest completes the swap.
      await expectHttpError(
        accountTokens.verifyEmail(tokenX, META),
        400,
        "INVALID_USER_TOKEN",
      );
      await accountTokens.verifyEmail(tokenY, META);
      const rows = await platform.run((db) =>
        listAccountEmails(db, principal.accountId),
      );
      const recovery = rows.find((e) => e.kind === "recovery");
      expect(recovery?.normalizedEmail).toBe(y);
      expect(recovery?.verifiedAt).not.toBeNull();
    },
    T,
  );
});
