import { randomUUID } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type {
  AccountView,
  MembershipView,
  PlatformTokensData,
} from "@myofficehrm/contracts";
import {
  countRecentFailedLogins,
  findAccountById,
  findAccountByVerifiedEmail,
  findAccountEmailByNormalized,
  findPlatformSessionById,
  findPlatformSetting,
  insertAccountAuthEvent,
  insertAccountPasswordHistory,
  insertPlatformSession,
  listAccountEmails,
  listAccountPasswordHistory,
  listAccountTokens,
  lockPlatformSessionById,
  revokePendingAccountTokens,
  revokePlatformSession,
  revokePlatformSessionsForAccount,
  rotatePlatformSessionToken,
  setAccountDefaultTenant,
  setAccountPassword,
  updateAccountLoginState,
  type AccountRow,
  type InsertAccountAuthEventInput,
  type PlatformDb,
  type PlatformExecutor,
  type PlatformSessionRow,
  type PlatformTx,
} from "@myofficehrm/db-catalog";

import {
  MEMBERSHIP_INDEX,
  type MembershipIndex,
} from "../../shared/auth/account-ports.js";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AuthTokenService,
  MFA_CHALLENGE_TTL_SECONDS,
  REFRESH_TOKEN_TTL_DAYS,
} from "../../shared/auth/auth.tokens.js";
import { CredentialsService } from "../../shared/auth/credentials.service.js";
import {
  invalidCredentials,
  passwordPolicyViolation,
  tenantAccessDenied,
  unauthenticated,
} from "../../shared/auth/errors.js";
import {
  checkComplexity,
  isLockedOut,
  normalizeEmail,
  parsePlatformCredentialPolicy,
  passwordProfile,
  PLATFORM_PASSWORD_POLICY_KEY,
  progressiveDelayMs,
  type PlatformCredentialPolicy,
} from "../../shared/auth/password-policy.js";
import { auditMeta, type RequestMeta } from "../../shared/auth/request-meta.js";
import type { Env } from "../../shared/config/env.schema.js";
import {
  hostBoundTenantId,
  TenantContext,
} from "../../shared/tenancy/tenant-context.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";

/** Cap the history argon2 sweep — a huge `historyCount` can't DoS a set. */
const HISTORY_VERIFY_CAP = 10;

/**
 * Exact replay evidence is bounded to the newest 20 rotated-out refresh
 * hashes. This caps row growth on long-lived sessions; once an older hash
 * is displaced from the window it can no longer be distinguished from a
 * never-valid secret, so the revocation guarantee is deliberately the
 * retention window rather than the session's whole rotation history.
 */
export const PREVIOUS_REFRESH_TOKEN_HASH_RETENTION = 20;

/** Internal issue result — the wire tokens + the cookie material. */
export interface IssuedPlatformTokens {
  tokens: PlatformTokensData;
  refreshToken: string;
  csrfCookieValue: string;
}

export type LoginOutcome =
  | { mfaRequired: true; mfaChallenge: string; mfaChallengeExpiresIn: number }
  | { mfaRequired: false; issued: IssuedPlatformTokens };

/**
 * Global login + the platform session lifecycle (adr/0008, `07` §1) —
 * the catalog Account surface; no tenant context anywhere here.
 *
 * - **Constant shape**: unknown account, wrong password, soft-locked,
 *   throttled, and non-active accounts all surface the same
 *   `INVALID_CREDENTIALS` 401 and all pay the argon2 cost
 *   (`verifyDummy`/verify-anyway). The reason lands in
 *   `account_auth_events` (misses record `email_attempted`).
 * - **Progressive lockout keyed on (account, ip)**: the window count of
 *   failed `login` rows in `account_auth_events` (persistent, multi-
 *   instance-safe — survives a restart). Past `freeAttempts` the next
 *   attempt must wait a doubling delay since the last failure; at
 *   `softLockAttempts` the pair is soft-locked for the window. The
 *   Account's `failedLoginAttempts`/`lockedUntil` hold only the
 *   (higher-threshold) account-wide soft lock. `AuthRateLimitGuard`
 *   stays the in-process front-line throttle.
 * - **MFA** enrolled → a challenge, not a session (`AccountMfaService`).
 * - **Platform session**: rotating refresh credential, strict single
 *   live token; reuse revokes the session (the family) — every tenant
 *   session derived from it dies via the guard's psid check.
 */
@Injectable()
export class AccountAuthService {
  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly platform: PlatformExecutor,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(CredentialsService)
    private readonly credentials: CredentialsService,
    @Inject(MEMBERSHIP_INDEX) private readonly memberships: MembershipIndex,
    @Inject(PlatformAuditWriter) private readonly audit: PlatformAuditWriter,
    @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
    @Inject(TenantContext) private readonly tenantContext: TenantContext,
  ) {}

  /** The platform credential policy — `platform_settings` or defaults.
   *  Pass the caller's transaction when inside one: a nested pool read
   *  while the tx holds its connection is the pool-starvation pattern
   *  (platform-dek.service.ts `read`). */
  async credentialPolicy(
    db?: PlatformDb | PlatformTx,
  ): Promise<PlatformCredentialPolicy> {
    const value = await (db === undefined
      ? this.platform.run((handle) =>
          findPlatformSetting(handle, PLATFORM_PASSWORD_POLICY_KEY),
        )
      : findPlatformSetting(db, PLATFORM_PASSWORD_POLICY_KEY));
    return parsePlatformCredentialPolicy(value);
  }

  /** Telemetry write — its own statement: an attempt's event outlives
   *  the attempt's outcome. */
  async event(input: InsertAccountAuthEventInput, meta: RequestMeta) {
    await this.platform.run((db) =>
      insertAccountAuthEvent(db, {
        ...input,
        ip: meta.ip ?? null,
        userAgent: meta.userAgent ?? null,
      }),
    );
  }

  async login(
    input: { email: string; password: string },
    meta: RequestMeta,
  ): Promise<LoginOutcome> {
    const normalized = normalizeEmail(input.email);
    const policy = await this.credentialPolicy();
    const found = await this.platform.run((db) =>
      findAccountByVerifiedEmail(db, normalized, { kind: "primary" }),
    );
    const fail = async (
      failureReason: string,
      account?: AccountRow,
    ): Promise<never> => {
      await this.event(
        {
          eventType: "login",
          success: false,
          failureReason,
          ...(account === undefined
            ? { emailAttempted: normalized }
            : { platformUserId: account.id }),
        },
        meta,
      );
      throw invalidCredentials();
    };

    if (found === undefined) {
      await this.credentials.verifyDummy(input.password);
      return fail("unknown-account");
    }
    const account = found.account;
    const now = new Date();

    // (account, ip) progressive dimension — counted, never in-memory.
    const window = await this.platform.run((db) =>
      countRecentFailedLogins(db, {
        platformUserId: account.id,
        ip: meta.ip ?? null,
        since: new Date(now.getTime() - policy.lockout.windowMinutes * 60_000),
      }),
    );
    if (window.count >= policy.lockout.softLockAttempts) {
      await this.credentials.verifyDummy(input.password);
      if (window.count === policy.lockout.softLockAttempts) {
        await this.event(
          {
            eventType: "lockout",
            success: true,
            platformUserId: account.id,
            failureReason: "ip-soft-lock",
          },
          meta,
        );
      }
      return fail("ip-soft-lock", account);
    }
    const delay = progressiveDelayMs(window.count, policy);
    if (
      delay > 0 &&
      window.latestAt !== null &&
      now.getTime() - window.latestAt.getTime() < delay
    ) {
      await this.credentials.verifyDummy(input.password);
      return fail("throttled", account);
    }

    const passwordOk =
      account.passwordHash === null
        ? await this.credentials.verifyDummy(input.password)
        : await this.credentials.verifyPassword(
            account.passwordHash,
            input.password,
          );

    if (account.status !== "active") return fail("account-not-active", account);
    if (isLockedOut(account.lockedUntil, now)) {
      return fail("account-soft-lock", account);
    }
    if (!passwordOk) {
      const attempts = account.failedLoginAttempts + 1;
      const locked = attempts >= policy.lockout.accountSoftLockAttempts;
      await this.platform.run((db) =>
        updateAccountLoginState(db, account.id, {
          failedLoginAttempts: locked ? 0 : attempts,
          ...(locked
            ? {
                lockedUntil: new Date(
                  now.getTime() +
                    policy.lockout.accountSoftLockMinutes * 60_000,
                ),
              }
            : {}),
        }),
      );
      return fail(locked ? "account-soft-lock" : "bad-credentials", account);
    }

    await this.platform.run((db) =>
      updateAccountLoginState(db, account.id, {
        failedLoginAttempts: 0,
        lockedUntil: null,
      }),
    );

    if (account.mfaEnabled) {
      const mfaChallenge = await this.tokens.signMfaChallenge({
        sub: account.id,
        purpose: "mfa-challenge",
      });
      await this.event(
        {
          eventType: "mfa-challenge",
          success: true,
          platformUserId: account.id,
        },
        meta,
      );
      return {
        mfaRequired: true,
        mfaChallenge,
        mfaChallengeExpiresIn: MFA_CHALLENGE_TTL_SECONDS,
      };
    }

    const issued = await this.issuePlatformSession(account, meta, {
      mfaVerifiedAt: null,
    });
    await this.event(
      { eventType: "login", success: true, platformUserId: account.id },
      meta,
    );
    return { mfaRequired: false, issued };
  }

  /**
   * The session-issuance path — login success, MFA verify, and password
   * change land here so the token set/cookie shape is identical.
   */
  async issuePlatformSession(
    account: AccountRow,
    meta: RequestMeta,
    opts: { mfaVerifiedAt: Date | null; tx?: PlatformTx },
  ): Promise<IssuedPlatformTokens> {
    const now = new Date();
    const sessionId = randomUUID();
    const refreshToken = this.tokens.mintRefreshToken(sessionId);
    const write = async (db: PlatformDb | PlatformTx) => {
      const session = await insertPlatformSession(db, {
        id: sessionId,
        platformUserId: account.id,
        refreshTokenHash: this.tokens.hashToken(refreshToken),
        authMethod: "password",
        mfaVerifiedAt: opts.mfaVerifiedAt,
        ...(meta.deviceInfo === undefined
          ? {}
          : { deviceInfo: meta.deviceInfo }),
        ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
        ...(meta.ip === undefined ? {} : { ip: meta.ip }),
        lastUsedAt: now,
        expiresAt: new Date(
          now.getTime() + REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
        ),
      });
      await updateAccountLoginState(db, account.id, { lastLoginAt: now });
      return session;
    };
    const session =
      opts.tx === undefined
        ? await this.platform.run((db) => write(db))
        : await write(opts.tx);
    return this.tokensFor(account, session, refreshToken);
  }

  /** The wire token set for a live platform session. */
  private async tokensFor(
    account: AccountRow,
    session: PlatformSessionRow,
    refreshToken: string,
  ): Promise<IssuedPlatformTokens> {
    const accessToken = await this.tokens.signPlatformAccessToken({
      sub: account.id,
      psid: session.id,
    });
    const csrf = this.tokens.issueCsrfMaterial();
    const memberships = await this.membershipViews(account.id);
    return {
      tokens: {
        accessToken,
        accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
        refreshToken,
        csrfToken: csrf.csrfToken,
        account: await this.accountView(account),
        memberships,
        defaultTenantId: account.defaultTenantId,
        autoSelectTenantId: this.autoSelect(
          memberships,
          account.defaultTenantId,
        ),
      },
      refreshToken,
      csrfCookieValue: csrf.cookieValue,
    };
  }

  /**
   * `memberships[]` from the derived index — live tenants only. On a
   * host-resolved tenant origin (fixed/vanity/subdomain) the picker is bound
   * to that tenant: offering another membership would mint a tenant token the
   * resolution middleware must reject on every subsequent request.
   */
  async membershipViews(accountId: string): Promise<MembershipView[]> {
    const rows = await this.memberships.listForAccount(accountId);
    const hostTenant = hostBoundTenantId(this.tenantContext.get());
    return rows
      .filter(
        (m) =>
          m.tenantStatus === "active" &&
          (hostTenant === undefined || m.tenantId === hostTenant),
      )
      .map((m) => ({
        tenantId: m.tenantId,
        slug: m.slug,
        name: m.name,
        status: m.status,
        lastAccessedAt: m.lastAccessedAt?.toISOString() ?? null,
      }));
  }

  /**
   * adr/0008 auto-select: a fixed-tenant deployment always names its
   * tenant; otherwise a currently eligible default-tenant preference wins;
   * otherwise exactly one ACTIVE membership does. `memberships` is already
   * the server-filtered picker list (live tenants + host binding), so an
   * invalid pin is ignored here, never repaired or deleted.
   */
  autoSelect(
    memberships: MembershipView[],
    defaultTenantId: string | null,
  ): string | null {
    const fixed = this.config.get("TENANT_FIXED_ID", { infer: true });
    // Env validation already canonicalizes the UUID; lowercase here too so
    // the wire value stays PostgreSQL-canonical even for injected/test config.
    if (fixed !== undefined && fixed !== "") return fixed.toLowerCase();
    if (
      defaultTenantId !== null &&
      memberships.some(
        (m) => m.tenantId === defaultTenantId && m.status === "active",
      )
    ) {
      return defaultTenantId;
    }
    const active = memberships.filter((m) => m.status === "active");
    return active.length === 1 ? active[0]!.tenantId : null;
  }

  /**
   * Pin the Account's default-tenant preference. This is account
   * self-service in the same category as a password change: a pure
   * preference write, independent of tenant entry. Validation deliberately
   * uses the picker's own source and stops at membership-index level —
   * entry policy/MFA remain entry's business, and every later use is
   * re-verified authoritatively by select-tenant.
   */
  async pinDefaultTenant(accountId: string, tenantId: string): Promise<string> {
    const targetTenantId = tenantId.toLowerCase();
    const rows = await this.memberships.listForAccount(accountId);
    // Host binding constrains picker visibility, auto-selection, and tenant
    // entry — never this global Account preference write. A valid cross-host
    // membership may be pinned here; on the incompatible host the pin simply
    // is not visible or auto-selected.
    const eligible = rows.some(
      (m) =>
        m.tenantId === targetTenantId &&
        m.status === "active" &&
        m.tenantStatus === "active",
    );
    if (!eligible) throw tenantAccessDenied();
    const written = await this.platform.run((db) =>
      setAccountDefaultTenant(db, accountId, targetTenantId),
    );
    // A stateless access token can outlive the session rows by seconds. If
    // erasure/disablement won the row-lock race after membership validation,
    // the lifecycle-aware UPDATE writes zero rows — the request must fail
    // rather than report a preference it did not store.
    if (!written) throw unauthenticated("Session expired or revoked");
    return targetTenantId;
  }

  async accountView(account: AccountRow): Promise<AccountView> {
    const [emails, pendingChanges, verifyTokens] = await this.platform.run(
      async (db) => {
        const rows = await listAccountEmails(db, account.id);
        const pending = await listAccountTokens(db, account.id, "emailChange");
        const verify = await listAccountTokens(db, account.id, "emailVerify");
        return [rows, pending, verify] as const;
      },
    );
    const primary = emails.find((e) => e.kind === "primary");
    const recovery = emails.find((e) => e.kind === "recovery");
    // An expired confirmation link is dead — surfacing it as pending would
    // direct the user at a confirm the server no longer accepts.
    const now = Date.now();
    const pending = pendingChanges.find(
      (row) =>
        row.status === "pending" &&
        row.targetEmail !== null &&
        row.expiresAt.getTime() > now,
    );
    // A staged recovery replacement is a live verification token whose
    // target matches NO existing row — row-backed verification tokens
    // belong to the rows themselves, not to a pending replacement.
    const rowTargets = new Set(emails.map((e) => e.normalizedEmail));
    const staged = verifyTokens.find(
      (row) =>
        row.status === "pending" &&
        row.targetEmail !== null &&
        row.expiresAt.getTime() > now &&
        !rowTargets.has(row.targetEmail),
    );
    return {
      id: account.id,
      email: primary?.email ?? "",
      emailVerified: primary?.verifiedAt != null,
      recoveryEmail: recovery?.email ?? null,
      recoveryEmailVerified: recovery?.verifiedAt != null,
      pendingRecoveryEmail: staged?.targetEmail ?? null,
      pendingPrimaryEmail: pending?.targetEmail ?? null,
      displayName: account.displayName,
      status: account.status,
      mfaEnabled: account.mfaEnabled,
    };
  }

  /**
   * Rotation with reuse detection (`13` §4) — throws `UNAUTHENTICATED`
   * on every failure shape; the reason lands in the event row. The
   * session row is `FOR UPDATE`-locked: concurrent refreshes serialize
   * and the loser reads the rotated hash → reuse → the session (and with
   * it every tenant session) dies.
   */
  async refresh(
    presentedToken: string,
    meta: RequestMeta,
  ): Promise<IssuedPlatformTokens> {
    const parsed = this.tokens.parseRefreshToken(presentedToken);
    if (parsed === undefined || !isUuid(parsed.sessionId)) {
      await this.event(
        {
          eventType: "token-refresh",
          success: false,
          failureReason: "malformed",
        },
        meta,
      );
      throw unauthenticated("Invalid refresh token");
    }
    const now = new Date();
    const newToken = this.tokens.mintRefreshToken(parsed.sessionId);
    const outcome = await this.platform.transaction(async (tx) => {
      const session = await lockPlatformSessionById(tx, parsed.sessionId);
      if (session === undefined)
        return { ok: false, reason: "unknown-session" } as const;
      if (session.revokedAt !== null) {
        return {
          ok: false,
          reason: "revoked",
          accountId: session.platformUserId,
        } as const;
      }
      if (session.expiresAt.getTime() <= now.getTime()) {
        await revokePlatformSession(tx, session.id, "expired", now);
        return {
          ok: false,
          reason: "expired",
          accountId: session.platformUserId,
        } as const;
      }
      const presentedHash = this.tokens.hashToken(presentedToken);
      if (session.refreshTokenHash !== presentedHash) {
        if (session.previousRefreshTokenHashes.includes(presentedHash)) {
          // A retained rotated-out, once-valid credential on a live session
          // → the whole family dies (reuse detection, `13` §4). A
          // never-valid secret is only a failed credential below — otherwise
          // the psid exposed in access tokens would be global revocation
          // authority.
          await revokePlatformSession(tx, session.id, "reuse-detected", now);
          return {
            ok: false,
            reason: "reuse-detected",
            accountId: session.platformUserId,
          } as const;
        }
        return {
          ok: false,
          reason: "bad-secret",
          accountId: session.platformUserId,
        } as const;
      }
      const account = await findAccountById(tx, session.platformUserId);
      if (account === undefined || account.status !== "active") {
        await revokePlatformSession(tx, session.id, "admin-revoke", now);
        return {
          ok: false,
          reason: "inactive-account",
          accountId: session.platformUserId,
        } as const;
      }
      await rotatePlatformSessionToken(tx, session.id, {
        refreshTokenHash: this.tokens.hashToken(newToken),
        previousRefreshTokenHashes: [
          ...session.previousRefreshTokenHashes,
          session.refreshTokenHash,
        ].slice(-PREVIOUS_REFRESH_TOKEN_HASH_RETENTION),
        lastUsedAt: now,
      });
      return { ok: true, session, account } as const;
    });
    if (!outcome.ok) {
      await this.event(
        {
          eventType: "token-refresh",
          success: false,
          failureReason: outcome.reason,
          ...("accountId" in outcome
            ? { platformUserId: outcome.accountId }
            : {}),
        },
        meta,
      );
      throw unauthenticated("Invalid refresh token");
    }
    await this.event(
      {
        eventType: "token-refresh",
        success: true,
        platformUserId: outcome.account.id,
      },
      meta,
    );
    return this.tokensFor(outcome.account, outcome.session, newToken);
  }

  /**
   * Global sign-out — revoke the platform session named by the refresh
   * credential (hash must match — a forged `<psid>.x` is a silent no-op,
   * never a family kill) or by the caller's platform bearer. Every
   * tenant session derived from it dies via psid. Idempotent.
   */
  async logout(
    input: { refreshToken?: string; platformSessionId?: string },
    meta: RequestMeta,
  ): Promise<void> {
    const now = new Date();
    let target: PlatformSessionRow | undefined;
    if (input.refreshToken !== undefined) {
      const parsed = this.tokens.parseRefreshToken(input.refreshToken);
      if (parsed !== undefined && isUuid(parsed.sessionId)) {
        const session = await this.platform.run((db) =>
          findPlatformSessionById(db, parsed.sessionId),
        );
        if (
          session !== undefined &&
          session.refreshTokenHash === this.tokens.hashToken(input.refreshToken)
        ) {
          target = session;
        }
      }
    }
    if (target === undefined && input.platformSessionId !== undefined) {
      target = await this.platform.run((db) =>
        findPlatformSessionById(db, input.platformSessionId!),
      );
    }
    if (target === undefined || target.revokedAt !== null) return;
    await this.platform.run((db) =>
      revokePlatformSession(db, target.id, "user-signout", now),
    );
    await this.event(
      {
        eventType: "logout",
        success: true,
        platformUserId: target.platformUserId,
      },
      meta,
    );
  }

  /**
   * Account password change (adr/0008 — one credential): current
   * password re-verified, the new one through the platform policy
   * (complexity + history), then in ONE platform transaction: the new
   * hash + profile + change stamp, the outgoing hash into history, EVERY
   * platform session revoked (`credential-change` — every tenant session
   * dies via psid), and the platform audit row. The caller gets a fresh
   * platform session so it can re-enter.
   */
  async changePassword(
    principal: { accountId: string },
    input: { currentPassword: string; newPassword: string },
    meta: RequestMeta,
  ): Promise<IssuedPlatformTokens> {
    const account = await this.platform.run((db) =>
      findAccountById(db, principal.accountId),
    );
    if (account === undefined || account.passwordHash === null) {
      throw invalidCredentials();
    }
    const now = new Date();
    const fail = async (failureReason: string): Promise<never> => {
      await this.event(
        {
          eventType: "password-change",
          success: false,
          failureReason,
          platformUserId: account.id,
        },
        meta,
      );
      throw invalidCredentials();
    };
    // The current-password check is a password oracle like any other —
    // it consults and feeds the same account-wide soft lock as login,
    // so a hijacked session cannot grind the credential at rate-limit pace.
    if (isLockedOut(account.lockedUntil, now)) {
      return fail("account-soft-lock");
    }
    const ok = await this.credentials.verifyPassword(
      account.passwordHash,
      input.currentPassword,
    );
    if (!ok) {
      const policy = await this.credentialPolicy();
      const attempts = account.failedLoginAttempts + 1;
      const locked = attempts >= policy.lockout.accountSoftLockAttempts;
      await this.platform.run((db) =>
        updateAccountLoginState(db, account.id, {
          failedLoginAttempts: locked ? 0 : attempts,
          ...(locked
            ? {
                lockedUntil: new Date(
                  now.getTime() +
                    policy.lockout.accountSoftLockMinutes * 60_000,
                ),
              }
            : {}),
        }),
      );
      return fail(locked ? "account-soft-lock" : "bad-credentials");
    }
    const newHash = await this.assertAndHash(account, input.newPassword);
    const issued = await this.platform.transaction(async (tx) => {
      if (account.failedLoginAttempts > 0 || account.lockedUntil !== null) {
        await updateAccountLoginState(tx, account.id, {
          failedLoginAttempts: 0,
          lockedUntil: null,
        });
      }
      await this.applyCredential(
        tx,
        account,
        newHash,
        input.newPassword,
        meta,
        {
          action: "account.password.change",
        },
      );
      return this.issuePlatformSession(account, meta, {
        mfaVerifiedAt: null,
        tx,
      });
    });
    await this.event(
      {
        eventType: "password-change",
        success: true,
        platformUserId: account.id,
      },
      meta,
    );
    return issued;
  }

  /** Complexity + history (platform credential policy) → the new hash.
   *  Throws PASSWORD_POLICY_VIOLATION. */
  async assertAndHash(account: AccountRow, candidate: string): Promise<string> {
    const policy = await this.credentialPolicy();
    const violations = checkComplexity(candidate, policy);
    if (violations.length > 0) throw passwordPolicyViolation(violations);
    const recent = await this.platform.run((db) =>
      listAccountPasswordHistory(
        db,
        account.id,
        Math.min(policy.historyCount, HISTORY_VERIFY_CAP),
      ),
    );
    const prior =
      account.passwordHash === null
        ? recent
        : [account.passwordHash, ...recent];
    for (const hash of prior) {
      if (await this.credentials.verifyPassword(hash, candidate)) {
        throw passwordPolicyViolation(["history-reuse"]);
      }
    }
    return this.credentials.hashPassword(candidate);
  }

  /**
   * The credential-set unit inside the caller's platform tx: hash +
   * profile + change stamp, outgoing hash → history, every platform
   * session revoked (`credential-change`), the audit row. MFA is never
   * touched (a reset/change must not disable the second factor).
   */
  async applyCredential(
    tx: PlatformTx,
    account: AccountRow,
    newHash: string,
    plaintext: string,
    meta: RequestMeta,
    audit: { action: string },
  ): Promise<void> {
    const now = new Date();
    const profile = passwordProfile(plaintext);
    await setAccountPassword(tx, account.id, {
      passwordHash: newHash,
      profileLength: profile.length,
      profileClasses: profile.classes,
      changedAt: now,
    });
    if (account.passwordHash !== null) {
      await insertAccountPasswordHistory(tx, account.id, account.passwordHash);
    }
    const revoked = await revokePlatformSessionsForAccount(
      tx,
      account.id,
      "credential-change",
      now,
    );
    // A pending email-change verification was authorized under the OLD
    // credential. If it outlives the credential change, its holder can
    // still confirm and move sign-in — and every future password reset —
    // to an address they control, undoing the recovery. The revocation
    // dies with the old credential exactly like the sessions above.
    await revokePendingAccountTokens(tx, account.id, "emailChange", now);
    // Outstanding password-reset links die with the old credential too.
    // They were minted — possibly to a mailbox the attacker controls —
    // inside the compromise window; once the credential moves, a surviving
    // link would let its holder simply reset the password AGAIN and retake
    // the account after the victim's own remediation. The consuming token
    // of a reset in flight is already `used` by the time this runs
    // (resetPassword marks it first), so the sweep cannot self-revoke.
    await revokePendingAccountTokens(tx, account.id, "passwordReset", now);
    await this.audit.append(tx, {
      action: audit.action,
      actorId: account.id,
      actorType: "user",
      entityType: "account",
      entityId: account.id,
      changedFields: ["lastPasswordChangeAt", "passwordHash"],
      newValues: {
        lastPasswordChangeAt: now,
        platformSessionsRevoked: revoked,
      },
      ...auditMeta(meta),
    });
  }

  /** Whether `normalizedEmail` is a VERIFIED address of `accountId`. */
  async isVerifiedAddressOf(
    accountId: string,
    normalizedEmail: string,
  ): Promise<boolean> {
    const row = await this.platform.run((db) =>
      findAccountEmailByNormalized(db, normalizedEmail),
    );
    return (
      row !== undefined &&
      row.platformUserId === accountId &&
      row.verifiedAt !== null
    );
  }
}

function isUuid(value: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(value);
}
