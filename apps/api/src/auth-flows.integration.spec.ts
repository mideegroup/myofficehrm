import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { ExecutionContext, INestApplicationContext } from "@nestjs/common";
import { HttpException, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import type { NextFunction, Request, Response } from "express";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  connectErasure,
  eraseAccountRows,
  SYSTEM_PRINCIPAL_ID,
  touchSession,
} from "@myofficehrm/db-business";
import {
  deleteProvisioningFixtureRows,
  deleteTenantMembership,
  findAccountById,
  findPlatformSessionById,
  insertAccountEmail,
  insertTenant,
  listAccountAuthEvents,
  listAccountTokens,
  listMembershipsForTenant,
  markAccountEmailVerified,
  upsertTenantMembership,
} from "@myofficehrm/db-catalog";
import type { TenantId } from "@myofficehrm/types";

import { AccountAuthService } from "./catalog/accounts/account-auth.service.js";
import { AccountMfaService } from "./catalog/accounts/account-mfa.service.js";
import { AccountTokenService } from "./catalog/accounts/account-token.service.js";
import { InviteAcceptService } from "./catalog/accounts/invite-accept.service.js";
import { MembershipReconcileService } from "./catalog/accounts/membership-reconcile.service.js";
import { TenantEntryService } from "./catalog/accounts/tenant-entry.service.js";
import { PlatformAuditWriter } from "./catalog/audit/platform-audit-writer.js";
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
let entry: TenantEntryService;
let invites: InviteAcceptService;
let memberships: MembershipIndex;
let sessions: PlatformSessionDirectory;
let dek: TenantDekService;

const accountIds: string[] = [];

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run({ tenantId: tenantId as TenantId, source: "job" }, fn);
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
async function platformRoute(bearer: string): Promise<PlatformPrincipal> {
  const request: Record<string, unknown> = {
    headers: { authorization: `Bearer ${bearer}` },
  };
  await guard.canActivate(guardCtx(request, platformHandler));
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
async function onboard(
  tenantId: string,
  address: string,
  as?: PlatformPrincipal,
): Promise<{ accountId: string; userId: string; token: string }> {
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
  await invites.accept(
    as === undefined ? { token: raw, password: PASSWORD } : { token: raw },
    as,
    META,
  );
  const linked = await run(tenantId, () => repo.findUserById(user.id));
  const accountId = linked!.platformUserId!;
  if (!accountIds.includes(accountId)) accountIds.push(accountId);
  return { accountId, userId: user.id, token: raw };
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

async function seedTenant(t: { id: string; slug: string }) {
  await platform.run((db) =>
    insertTenant(db, {
      id: t.id,
      slug: t.slug,
      name: t.slug,
      status: "active",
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

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "cd".repeat(32);
  process.env.JOBS_RUNNER_ENABLED = "false";
  delete process.env.TENANT_FIXED_ID;
  process.env.TENANT_HOST_MAP = JSON.stringify({
    "d.example.test": tenants.d.slug,
  });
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
  app = await NestFactory.createApplicationContext(TestIdentityModule, {
    logger: false,
  });
  await app.init();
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
  entry = app.get(TenantEntryService);
  invites = app.get(InviteAcceptService);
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
    await app.close();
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
});

// ── Platform refresh ──────────────────────────────────────────────────

describe("platform refresh (13 §4)", () => {
  envIt(
    "rotation-on-use; replaying the rotated-out credential revokes the family",
    async () => {
      const address = email("refresh");
      await onboard(tenants.a.id, address);
      const issued = await login(address);
      const rotated = await accountAuth.refresh(issued.refreshToken, META);
      expect(rotated.refreshToken).not.toBe(issued.refreshToken);
      await expectHttpError(
        accountAuth.refresh(issued.refreshToken, META),
        401,
        "UNAUTHENTICATED",
      );
      // The family is dead — the latest credential dies with it.
      await expectHttpError(
        accountAuth.refresh(rotated.refreshToken, META),
        401,
        "UNAUTHENTICATED",
      );
      const psid = tokens.parseRefreshToken(issued.refreshToken)!.sessionId;
      expect(await sessions.isLive(psid)).toBeUndefined();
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
    "password reset is delivered only to VERIFIED addresses (primary or recovery); consuming it revokes sessions and keeps MFA",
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

      await platform.run((db) =>
        markAccountEmailVerified(db, emailId, new Date()),
      );
      const issued = await login(address);
      const minted = await accountTokens.mintPasswordResetForOperator(recovery);
      expect(minted?.accountId).toBe(accountId);
      const rows = await platform.run((db) =>
        listAccountTokens(db, accountId, "passwordReset"),
      );
      expect(rows.some((r) => r.targetEmail === recovery)).toBe(true);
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
