import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { ExecutionContext, INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AuthGuard } from "../../shared/auth/auth.guard.js";
import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import {
  PUBLIC_ROUTE_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import type { UserRow } from "../../shared/auth/rows.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import type { TenantId } from "@myofficehrm/types";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { AuthService, type IssuedTokens } from "./auth.service.js";
import { CredentialsService } from "./credentials.service.js";
import { MfaService } from "./mfa.service.js";
import { SessionService } from "./session.service.js";
import {
  base32Decode,
  encryptTotpSecret,
  generateTotpSecret,
  parseTotpEncryptionKey,
  totpCode,
} from "./totp.js";
import { UserTokenService } from "./user-token.service.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedSystemPrincipalFixture,
  SYSTEM_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";

/**
 * Auth flow acceptance suite (P1-T4, `08` §4): login, rotation-on-use,
 * reuse-detected family revocation, lockout/expiry/history per
 * `PasswordPolicy`, `AuthenticationEvent` writes, the real `AuthGuard`
 * deny matrix, cross-tenant denial under the real executor + RLS,
 * `UserToken` consume flows, MFA enrollment/verify/recovery codes, and
 * raw-secret-at-rest assertions.
 *
 * DB-gated like the executor specs: needs BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL against a bootstrapped, migrated database (the
 * CI `integration` stage provides both). Everything runs through the
 * REAL Nest DI tree (`createApplicationContext(TestAuthModule)` =
 * SharedModule + PlatformModule — the same providers the app wires) —
 * services, repository, guards — inside
 * `TenantContext.run({source: "job"})`,
 * the sanctioned job re-establish path (adr/0007 cond 11); RLS scoping
 * is therefore the production path, not a test double.
 *
 * Fixtures: two random tenant ids per run (business rows carry no
 * catalog FK — 03 §12 value refs), unique emails per user. Teardown
 * deletes the tenant's rows under its own context (user deletes
 * cascade; events purged separately — telemetry survives user delete
 * by design, 03 §3).
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();
const PASSWORD = "Initial!Passw0rd9";

let app: INestApplicationContext;
let context: TenantContext;
let repo: AuthRepository;
let auth: AuthService;
let sessions: SessionService;
let userTokens: UserTokenService;
let mfa: MfaService;
let credentials: CredentialsService;
let tokens: AuthTokenService;
let guard: AuthGuard;

// Fixture bookkeeping for teardown.
const seededUserIds: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];
let policySeededB = false;

/**
 * The spec's composition root: SharedModule + PlatformModule is the
 * whole auth DI tree (context, executor, repository, token service,
 * guards, platform services) — TenantResolver/middleware are
 * deliberately absent because the suite re-establishes context via
 * TenantContext.run({source:"job"}) and never resolves a host (AppModule
 * is also unreachable — element-type `api` — from a platform/ spec).
 *
 * `TenantDekService` is bound HERE, not via CryptoModule — the element
 * matrix denies platform/ → catalog/ imports, so the suite composes the
 * service over the in-memory key store with the REAL env KEK provider:
 * every `dek1.` envelope below is real crypto; the catalog-row side of
 * the same path is proven in `catalog/crypto/crypto.integration.spec.ts`.
 *
 * Built lazily inside beforeAll: `ConfigModule.forRoot` runs
 * `validateEnv` at MODULE-EVAL time, so a static import of the module
 * tree throws on env-free runs (plain `pnpm test`) instead of gating.
 */
async function bootAuthContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { PlatformModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../platform.module.js"),
  ]);
  // Global like the prod CryptoModule — providers in a plain test
  // module are invisible inside PlatformModule's DI scope, so
  // MfaService's TenantDekService dep would resolve only through the
  // same global-registration path prod uses.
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
    imports: [SharedModule, PlatformModule, SpecCryptoModule],
  })
  class TestAuthModule {}
  const ctx = await NestFactory.createApplicationContext(TestAuthModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run({ tenantId: tenantId as TenantId, source: "job" }, fn);
}

const META = { ip: "203.0.113.7", userAgent: "auth-flows-spec/1.0" };

async function seedUser(
  tenantId: string,
  email: string,
  password = PASSWORD,
): Promise<UserRow> {
  const passwordHash = await credentials.hashPassword(password);
  const user = await run(tenantId, () =>
    repo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      passwordHash,
      displayName: "Spec User",
      status: "active",
      emailVerifiedAt: new Date(),
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  return user;
}

/** The tokens half of a successful login (asserts non-MFA shape). */
async function loginTokens(
  tenantId: string,
  email: string,
  password: string,
): Promise<IssuedTokens> {
  const outcome = await run(tenantId, () =>
    auth.login({ email, password }, META),
  );
  if (outcome.mfaRequired) throw new Error("login unexpectedly required MFA");
  return outcome.issued;
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

/** Catches and asserts HttpException status (+ optional canon code). */
async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
}

/** A mock ExecutionContext carrying a bare request for the real guard. */
function guardCtx(
  request: Record<string, unknown>,
  handler?: (...args: never[]) => unknown,
): ExecutionContext {
  return {
    getHandler: () => handler ?? (() => {}),
    getClass: () => function StubController() {},
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.AUTH_TOTP_ENCRYPTION_KEY ??= "ab".repeat(32);
  // The spec KEK is deliberately DIFFERENT from the legacy TOTP key —
  // dek1 envelopes can never collide with v1 ones.
  process.env.KMS_MASTER_KEY ??= "cd".repeat(32);
  // dek1 WRITES are explicit-activation (spec 14 §3 rollout gate) —
  // the schema default leaves them off, so the spec turns them on.
  process.env.AUTH_MFA_DEK_WRITE ??= "true";
  app = await bootAuthContext();
  context = app.get(TenantContext);
  repo = app.get(AuthRepository);
  auth = app.get(AuthService);
  sessions = app.get(SessionService);
  userTokens = app.get(UserTokenService);
  mfa = app.get(MfaService);
  credentials = app.get(CredentialsService);
  tokens = app.get(AuthTokenService);
  // useExisting registration: the same instance the pipeline runs.
  guard = app.get(AuthGuard);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedSystemPrincipalFixture(repo));
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of [tenantA, tenantB]) {
      await run(tenantId, async () => {
        await deleteTenantFixtureRows([tenantId]);
        for (const id of seededRoleIds) await repo.deleteRole(id);
        for (const id of seededPermissionIds) {
          await repo.deletePermission(id);
        }
        await repo.deletePasswordPolicy();
        await repo.deleteAllEvents();
      });
    }
  } finally {
    await app.close();
  }
});

describe("login — credentials + constant-shape failures (07 §1)", () => {
  envIt(
    "a seeded tenant user logs in; the refresh secret is sha256-at-rest, never the raw token",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      const user = await seedUser(tenantA, email);
      const issued = await loginTokens(tenantA, email, PASSWORD);

      const parsed = tokens.parseRefreshToken(issued.refreshToken);
      expect(parsed).toBeDefined();
      const session = await run(tenantA, () =>
        repo.findSession(parsed!.sessionId),
      );
      expect(session).toBeDefined();
      expect(session!.userId).toBe(user.id);
      // Raw-secret-at-rest: the row holds sha256(token), never the token.
      expect(session!.refreshTokenHash).toBe(
        tokens.hashToken(issued.refreshToken),
      );
      expect(session!.refreshTokenHash).not.toContain(issued.refreshToken);
      expect(session!.ip).toBe(META.ip);
      expect(session!.userAgent).toBe(META.userAgent);

      const events = await run(tenantA, () =>
        repo.listEvents({ userId: user.id, eventType: "login" }),
      );
      expect(events.some((e) => e.success)).toBe(true);
    },
  );

  envIt(
    "unknown user and wrong password produce the SAME INVALID_CREDENTIALS envelope; events still land",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      await seedUser(tenantA, email);

      let unknownErr: unknown;
      let wrongErr: unknown;
      await run(tenantA, () =>
        auth
          .login(
            { email: `ghost-${randomUUID()}@spec.invalid`, password: "x" },
            META,
          )
          .catch((e) => (unknownErr = e)),
      );
      await run(tenantA, () =>
        auth.login({ email, password: "Wrong!Pass999" }, META).catch((e) => {
          wrongErr = e;
        }),
      );
      expect(errorCode(unknownErr)).toBe("INVALID_CREDENTIALS");
      expect(errorCode(wrongErr)).toBe("INVALID_CREDENTIALS");
      expect(unknownErr).toBeInstanceOf(HttpException);
      expect((unknownErr as HttpException).getStatus()).toBe(401);
      expect((wrongErr as HttpException).getStatus()).toBe(401);

      // Telemetry distinguishes what the envelope can't (07 §1).
      const failures = await run(tenantA, () =>
        repo.listEvents({ eventType: "login" }),
      );
      expect(
        failures.some(
          (e) => !e.success && e.failureReason === "bad-credentials",
        ),
      ).toBe(true);
      expect(failures.some((e) => !e.success && e.userId === null)).toBe(true);
    },
  );
});

describe("session lifecycle — rotation-on-use + reuse detection (13 §4)", () => {
  envIt(
    "refresh rotates the stored hash; the previous credential is dead",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      await seedUser(tenantA, email);
      const first = await loginTokens(tenantA, email, PASSWORD);
      const second = await run(tenantA, () =>
        sessions.rotate(first.refreshToken, META),
      );

      expect(second.refreshToken).not.toBe(first.refreshToken);
      const session = await run(tenantA, () =>
        repo.findSession(second.session.id),
      );
      expect(session!.refreshTokenHash).toBe(
        tokens.hashToken(second.refreshToken),
      );

      // The rotated-out credential now fails UNAUTHENTICATED — and
      // (the critical check below) takes the family with it.
    },
  );

  envIt(
    "replaying a rotated-out refresh token revokes the WHOLE session family",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      await seedUser(tenantA, email);
      const first = await loginTokens(tenantA, email, PASSWORD);
      const rotated = await run(tenantA, () =>
        sessions.rotate(first.refreshToken, META),
      );

      // Attacker replays token 1 — reuse detection fires.
      const err = await run(tenantA, () =>
        sessions.rotate(first.refreshToken, META).catch((e: unknown) => e),
      );
      expect(errorCode(err)).toBe("UNAUTHENTICATED");

      const session = await run(tenantA, () =>
        repo.findSession(rotated.session.id),
      );
      expect(session!.revokedAt).not.toBeNull();
      expect(session!.revokedReason).toBe("reuse-detected");

      // The current legitimate token is dead too — family revocation.
      const err2 = await run(tenantA, () =>
        sessions.rotate(rotated.refreshToken, META).catch((e: unknown) => e),
      );
      expect(errorCode(err2)).toBe("UNAUTHENTICATED");

      const reuseEvent = await run(tenantA, () =>
        repo.listEvents({ eventType: "token-refresh" }),
      );
      expect(
        reuseEvent.some(
          (e) => !e.success && e.failureReason === "reuse-detected",
        ),
      ).toBe(true);
    },
  );

  envIt(
    "logout revokes the session its refresh credential names — but a forged '<sid>.<anything>' does NOT",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      await seedUser(tenantA, email);
      const issued = await loginTokens(tenantA, email, PASSWORD);
      const parsed = tokens.parseRefreshToken(issued.refreshToken)!;

      // sid is a claim in every access JWT — a leaked access token can
      // forge the locator but not the secret. Revocation must no-op on
      // the hash mismatch (and must NOT flag reuse, or the same forgery
      // would kill the family).
      await run(tenantA, () =>
        sessions.revokeForRefreshToken(`${parsed.sessionId}.forged`, META),
      );
      let session = await run(tenantA, () =>
        repo.findSession(parsed.sessionId),
      );
      expect(session!.revokedAt).toBeNull();

      await run(tenantA, () =>
        sessions.revokeForRefreshToken(issued.refreshToken, META),
      );
      session = await run(tenantA, () => repo.findSession(parsed.sessionId));
      expect(session!.revokedReason).toBe("user-signout");
      const err = await run(tenantA, () =>
        sessions.rotate(issued.refreshToken, META).catch((e: unknown) => e),
      );
      expect(errorCode(err)).toBe("UNAUTHENTICATED");
    },
  );
});

describe("PasswordPolicy consumer — lockout / expiry / history (03 §3)", () => {
  envIt(
    "lockoutAttempts locks the account; even the correct password 401s inside the window",
    { timeout: TEST_TIMEOUT },
    async () => {
      if (!policySeededB) {
        await run(tenantB, () =>
          repo.createPasswordPolicy({
            minLength: 8,
            requireUppercase: false,
            requireLowercase: false,
            requireDigit: false,
            requireSpecial: false,
            expiryDays: 30,
            historyCount: 3,
            lockoutAttempts: 3,
            lockoutDurationMinutes: 15,
          }),
        );
        policySeededB = true;
      }
      const email = `u-${randomUUID()}@spec.invalid`;
      const user = await seedUser(tenantB, email);

      for (let i = 0; i < 3; i++) {
        await run(tenantB, () =>
          auth.login({ email, password: "wrong" }, META).catch(() => {}),
        );
      }
      const lockedUser = await run(tenantB, () => repo.findUserById(user.id));
      expect(lockedUser!.lockedUntil).not.toBeNull();

      // Correct credentials still 401 — the lockout gate precedes success.
      const err = await run(tenantB, () =>
        auth
          .login({ email, password: PASSWORD }, META)
          .catch((e: unknown) => e),
      );
      expect(errorCode(err)).toBe("INVALID_CREDENTIALS");
      const events = await run(tenantB, () =>
        repo.listEvents({ userId: user.id, eventType: "login" }),
      );
      expect(events.some((e) => e.failureReason === "locked")).toBe(true);
    },
  );

  envIt(
    "password expiry — lastPasswordChangeAt older than expiryDays flags passwordChangeRequired",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      const user = await seedUser(tenantB, email);
      // Backdate the last change beyond the 30-day policy window.
      const hash = await credentials.hashPassword(PASSWORD);
      const old = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000);
      await run(tenantB, () => repo.setPassword(user.id, hash, old));

      const issued = await loginTokens(tenantB, email, PASSWORD);
      expect(issued.tokens.user.passwordChangeRequired).toBe(true);
    },
  );

  envIt(
    "password history — reusing a recent password is PASSWORD_POLICY_VIOLATION",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      const user = await seedUser(tenantB, email);
      const issued = await loginTokens(tenantB, email, PASSWORD);
      const principal = {
        userId: user.id,
        sessionId: (await run(tenantB, () =>
          repo.findSession(
            tokens.parseRefreshToken(issued.refreshToken)!.sessionId,
          ),
        ))!.id,
        tenantId: tenantB,
        user: {
          email: user.email,
          displayName: user.displayName,
          status: user.status,
          emailVerified: true,
          mfaEnabled: false,
          passwordChangeRequired: false,
        },
        permissions: new Set<string>(),
      } as unknown as AuthPrincipal;

      await run(tenantB, () =>
        auth.changePassword(
          principal,
          { currentPassword: PASSWORD, newPassword: "N3w!Password-2" },
          META,
        ),
      );
      // Reverting to the original violates historyCount=3.
      const err = await run(tenantB, () =>
        auth
          .changePassword(
            principal,
            { currentPassword: "N3w!Password-2", newPassword: PASSWORD },
            META,
          )
          .catch((e: unknown) => e),
      );
      expect(errorCode(err)).toBe("PASSWORD_POLICY_VIOLATION");
    },
  );
});

describe("AuthGuard — the real deny matrix (07 §2, 00 §3)", () => {
  envIt(
    "no bearer → 401; forged token → 401; valid token → principal + permission set",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      const user = await seedUser(tenantA, email);
      const issued = await loginTokens(tenantA, email, PASSWORD);

      await expectHttpError(
        run(tenantA, () => guard.canActivate(guardCtx({ headers: {} }))),
        401,
        "UNAUTHENTICATED",
      );
      await expectHttpError(
        run(tenantA, () =>
          guard.canActivate(
            guardCtx({ headers: { authorization: "Bearer forged.jwt.x" } }),
          ),
        ),
        401,
        "UNAUTHENTICATED",
      );

      const request: Record<string, unknown> = {
        headers: { authorization: `Bearer ${issued.tokens.accessToken}` },
      };
      const ok = await run(tenantA, () => guard.canActivate(guardCtx(request)));
      expect(ok).toBe(true);
      const principal = request["authPrincipal"] as AuthPrincipal;
      expect(principal.userId).toBe(user.id);
      expect(principal.sessionId).toBeDefined();
    },
  );

  envIt(
    "@RequiresPermissions — missing key → 403 PERMISSION_DENIED; granted key → pass; @Public → pass without a token",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      const user = await seedUser(tenantA, email);
      const issued = await loginTokens(tenantA, email, PASSWORD);
      const authedReq = {
        headers: { authorization: `Bearer ${issued.tokens.accessToken}` },
      };

      const inviteHandler = (): void => {};
      Reflect.defineMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ["user:invite"],
        inviteHandler,
      );

      // No grant yet → denied through the real guard.
      await expectHttpError(
        run(tenantA, () =>
          guard.canActivate(guardCtx(authedReq, inviteHandler)),
        ),
        403,
        "PERMISSION_DENIED",
      );

      // Grant role → permission → user; the SAME request now passes.
      const role = await run(tenantA, () =>
        repo.createRole({ key: "hr-admin", name: "HR Admin" }),
      );
      const permission = await run(tenantA, () =>
        repo.createPermission({ key: "user:invite" }),
      );
      seededRoleIds.push(role.id);
      seededPermissionIds.push(permission.id);
      await run(tenantA, async () => {
        await repo.grantPermissionToRole(role.id, permission.id);
        await repo.assignUserRole({ userId: user.id, roleId: role.id });
      });
      const request2: Record<string, unknown> = {
        headers: { authorization: `Bearer ${issued.tokens.accessToken}` },
      };
      expect(
        await run(tenantA, () =>
          guard.canActivate(guardCtx(request2, inviteHandler)),
        ),
      ).toBe(true);
      expect(
        (request2["authPrincipal"] as AuthPrincipal).permissions.has(
          "user:invite",
        ),
      ).toBe(true);

      const publicHandler = (): void => {};
      Reflect.defineMetadata(PUBLIC_ROUTE_KEY, true, publicHandler);
      expect(
        await run(tenantA, () =>
          guard.canActivate(guardCtx({ headers: {} }, publicHandler)),
        ),
      ).toBe(true);
    },
  );

  envIt(
    "a revoked session's access token dies immediately",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      await seedUser(tenantA, email);
      const issued = await loginTokens(tenantA, email, PASSWORD);
      const sessionId = tokens.parseRefreshToken(
        issued.refreshToken,
      )!.sessionId;
      await run(tenantA, () =>
        repo.revokeSession(sessionId, "admin-revoke", new Date()),
      );
      await expectHttpError(
        run(tenantA, () =>
          guard.canActivate(
            guardCtx({
              headers: { authorization: `Bearer ${issued.tokens.accessToken}` },
            }),
          ),
        ),
        401,
        "UNAUTHENTICATED",
      );
    },
  );
});

describe("cross-tenant denial — real RLS + tid claim check (00 §3)", () => {
  envIt(
    "tenant B's context cannot see tenant A's user; A-issued access tokens die under B",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      await seedUser(tenantA, email);
      const issued = await loginTokens(tenantA, email, PASSWORD);

      // Same email under B: no such user — identical INVALID_CREDENTIALS.
      const err = await run(tenantB, () =>
        auth
          .login({ email, password: PASSWORD }, META)
          .catch((e: unknown) => e),
      );
      expect(errorCode(err)).toBe("INVALID_CREDENTIALS");

      // A-minted access token presented inside B's tenant context → 401.
      await expectHttpError(
        run(tenantB, () =>
          guard.canActivate(
            guardCtx({
              headers: { authorization: `Bearer ${issued.tokens.accessToken}` },
            }),
          ),
        ),
        401,
        "UNAUTHENTICATED",
      );
    },
  );
});

describe("UserToken flows — invite / reset / verify (03 §3)", () => {
  envIt(
    "invite-accept creates an active user; the token is single-use",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `invited-${randomUUID()}@spec.invalid`;
      const raw = tokens.mintOpaqueToken();
      const row = await run(tenantA, () =>
        repo.createUserToken({
          email,
          type: "invite",
          tokenHash: tokens.hashToken(raw),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        }),
      );
      await run(tenantA, () =>
        userTokens.acceptInvite(
          { token: raw, password: "Ch0sen!Password1", displayName: "Invited" },
          META,
        ),
      );
      const user = await run(tenantA, () =>
        repo.findUserByNormalizedEmail(email),
      );
      expect(user).toBeDefined();
      expect(user!.status).toBe("active");
      seededUserIds.push({ tenantId: tenantA, userId: user!.id });

      const consumed = await run(tenantA, () =>
        repo.findUserTokenByHash(tokens.hashToken(raw)),
      );
      expect(consumed!.status).toBe("used");
      expect(consumed!.id).toBe(row.id);

      // Reuse → INVALID_USER_TOKEN.
      const err = await run(tenantA, () =>
        userTokens
          .acceptInvite(
            { token: raw, password: "Other!Pass2", displayName: "Again" },
            META,
          )
          .catch((e: unknown) => e),
      );
      expect(errorCode(err)).toBe("INVALID_USER_TOKEN");
    },
  );

  envIt(
    "password reset: request stores a hashed token; confirm sets the new password and kills sessions",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      const user = await seedUser(tenantA, email);
      const issued = await loginTokens(tenantA, email, PASSWORD);

      await run(tenantA, () => userTokens.requestPasswordReset(email, META));
      const pending = await run(tenantA, () =>
        repo.listUserTokensForUser(user.id, "passwordReset"),
      );
      expect(pending.length).toBe(1);
      // At-rest: sha256 hex — never a raw token.
      expect(pending[0]!.tokenHash).toMatch(/^[0-9a-f]{64}$/);
      expect(pending[0]!.createdBy).toBe(SYSTEM_PRINCIPAL_ID);

      // Seed the consume-side credential the mailer would have carried.
      const raw = tokens.mintOpaqueToken();
      await run(tenantA, async () => {
        await repo.revokePendingUserTokens(
          user.id,
          "passwordReset",
          new Date(),
        );
        await repo.createUserToken({
          userId: user.id,
          type: "passwordReset",
          tokenHash: tokens.hashToken(raw),
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        });
      });
      await run(tenantA, () =>
        userTokens.resetPassword(
          { token: raw, newPassword: "Res3t!Password9" },
          META,
        ),
      );

      // Old password dead, new password live; prior session revoked.
      const oldErr = await run(tenantA, () =>
        auth
          .login({ email, password: PASSWORD }, META)
          .catch((e: unknown) => e),
      );
      expect(errorCode(oldErr)).toBe("INVALID_CREDENTIALS");
      await loginTokens(tenantA, email, "Res3t!Password9");
      const prior = await run(tenantA, () =>
        repo.findSession(
          tokens.parseRefreshToken(issued.refreshToken)!.sessionId,
        ),
      );
      expect(prior!.revokedReason).toBe("credential-change");
    },
  );

  envIt(
    "email verify marks emailVerifiedAt; token hashes stay at rest only",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      const passwordHash = await credentials.hashPassword(PASSWORD);
      const user = await run(tenantA, () =>
        repo.createUser({
          email,
          normalizedEmail: email,
          passwordHash,
          displayName: "Unverified",
          status: "active",
          // no emailVerifiedAt
        }),
      );
      seededUserIds.push({ tenantId: tenantA, userId: user.id });

      const raw = tokens.mintOpaqueToken();
      await run(tenantA, () =>
        repo.createUserToken({
          userId: user.id,
          type: "emailVerify",
          tokenHash: tokens.hashToken(raw),
          expiresAt: new Date(Date.now() + 60 * 60 * 1000),
        }),
      );
      await run(tenantA, () => userTokens.verifyEmail(raw, META));
      const verified = await run(tenantA, () => repo.findUserById(user.id));
      expect(verified!.emailVerifiedAt).not.toBeNull();
    },
  );
});

describe("MFA — TOTP enrollment, challenge verify, recovery codes (07 §1)", () => {
  envIt(
    "enroll → confirm enables MFA; login then requires the second factor; a recovery code is single-use",
    { timeout: TEST_TIMEOUT },
    async () => {
      const email = `u-${randomUUID()}@spec.invalid`;
      const user = await seedUser(tenantA, email);
      const principal = {
        userId: user.id,
        sessionId: randomUUID(),
        tenantId: tenantA,
        user: {
          email: user.email,
          displayName: user.displayName,
          status: "active",
          emailVerified: true,
          mfaEnabled: false,
          passwordChangeRequired: false,
        },
        permissions: new Set<string>(),
      } as unknown as AuthPrincipal;

      const enrollData = await run(tenantA, () => mfa.enroll(principal, META));
      expect(enrollData.recoveryCodes.length).toBe(8);
      expect(enrollData.otpauthUrl).toContain("otpauth://totp/");

      // Secret at rest is the per-tenant-DEK envelope (P2-T4) — never
      // the base32 secret, never the legacy v1 deployment-key scheme.
      const stored = await run(tenantA, () => repo.findUserById(user.id));
      expect(stored!.totpSecret).not.toBeNull();
      expect(stored!.totpSecret).not.toContain(enrollData.secret);
      expect(stored!.totpSecret!.startsWith("dek1.")).toBe(true);
      expect(stored!.mfaEnabled).toBe(false); // pending until confirm

      const code = totpCode(base32Decode(enrollData.secret), Date.now());
      await run(tenantA, () => mfa.confirm(principal, code, META));
      const enabled = await run(tenantA, () => repo.findUserById(user.id));
      expect(enabled!.mfaEnabled).toBe(true);

      // Login now returns a challenge, not a session.
      const outcome = await run(tenantA, () =>
        auth.login({ email, password: PASSWORD }, META),
      );
      if (!outcome.mfaRequired) throw new Error("expected MFA challenge");

      // TOTP verify issues the session pair.
      const verifyCode = totpCode(base32Decode(enrollData.secret), Date.now());
      const issued = await run(tenantA, () =>
        mfa.verifyChallenge(
          { challenge: outcome.mfaChallenge, code: verifyCode },
          META,
        ),
      );
      expect(issued.tokens.accessToken).toBeDefined();

      // Recovery code path: one-time consume.
      const outcome2 = await run(tenantA, () =>
        auth.login({ email, password: PASSWORD }, META),
      );
      if (!outcome2.mfaRequired) throw new Error("expected MFA challenge");
      const recoveryIssued = await run(tenantA, () =>
        mfa.verifyChallenge(
          {
            challenge: outcome2.mfaChallenge,
            recoveryCode: enrollData.recoveryCodes[0]!,
          },
          META,
        ),
      );
      expect(recoveryIssued.tokens.accessToken).toBeDefined();

      // Reusing the same recovery code fails MFA_FAILED.
      const outcome3 = await run(tenantA, () =>
        auth.login({ email, password: PASSWORD }, META),
      );
      if (!outcome3.mfaRequired) throw new Error("expected MFA challenge");
      const err = await run(tenantA, () =>
        mfa
          .verifyChallenge(
            {
              challenge: outcome3.mfaChallenge,
              recoveryCode: enrollData.recoveryCodes[0]!,
            },
            META,
          )
          .catch((e: unknown) => e),
      );
      expect(errorCode(err)).toBe("MFA_FAILED");
    },
  );

  envIt(
    "legacy v1. ciphertext migrates: a verify under the interim key re-seals under the tenant DEK (P2-T4 disposition)",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Plant a pre-P2-T4 row: secret sealed under the adr/0006 interim
      // deployment key — the ONLY thing the legacy path can read.
      const email = `u-${randomUUID()}@spec.invalid`;
      const user = await seedUser(tenantA, email);
      const secret = generateTotpSecret();
      const legacyKey = parseTotpEncryptionKey(
        process.env.AUTH_TOTP_ENCRYPTION_KEY,
      )!;
      const legacyCt = encryptTotpSecret(secret.base32, legacyKey);
      await run(tenantA, () =>
        repo.setMfa(user.id, {
          mfaEnabled: true,
          totpSecret: legacyCt,
        }),
      );
      const planted = await run(tenantA, () => repo.findUserById(user.id));
      expect(planted!.totpSecret!.startsWith("v1.")).toBe(true);

      // The login+challenge path reads the legacy row — and the read
      // itself must re-seal it under the tenant DEK.
      const outcome = await run(tenantA, () =>
        auth.login({ email, password: PASSWORD }, META),
      );
      if (!outcome.mfaRequired) throw new Error("expected MFA challenge");
      const code = totpCode(base32Decode(secret.base32), Date.now());
      const issued = await run(tenantA, () =>
        mfa.verifyChallenge({ challenge: outcome.mfaChallenge, code }, META),
      );
      expect(issued.tokens.accessToken).toBeDefined();

      const migrated = await run(tenantA, () => repo.findUserById(user.id));
      expect(migrated!.totpSecret!.startsWith("dek1.")).toBe(true);
      expect(migrated!.totpSecret).not.toBe(legacyCt);
      expect(migrated!.totpSecret).not.toContain(secret.base32);
      expect(migrated!.mfaEnabled).toBe(true);

      // The CAS primitive on real rows: a stale expected value loses
      // and leaves the row untouched — a concurrent enrollment/confirm
      // always wins the write (PR-49 review).
      const lost = await run(tenantA, () =>
        repo.migrateTotpSecret(user.id, "v1.stale", "dek1.stale"),
      );
      expect(lost).toBe(false);
      const untouched = await run(tenantA, () => repo.findUserById(user.id));
      expect(untouched!.totpSecret).toBe(migrated!.totpSecret);

      // Post-migration verify still works — under the DEK alone (the
      // interim key is no longer needed for this row).
      const outcome2 = await run(tenantA, () =>
        auth.login({ email, password: PASSWORD }, META),
      );
      if (!outcome2.mfaRequired) throw new Error("expected MFA challenge");
      const code2 = totpCode(base32Decode(secret.base32), Date.now());
      const issued2 = await run(tenantA, () =>
        mfa.verifyChallenge(
          { challenge: outcome2.mfaChallenge, code: code2 },
          META,
        ),
      );
      expect(issued2.tokens.accessToken).toBeDefined();
    },
  );
});
