import { Inject, Injectable } from "@nestjs/common";

import {
  deleteAuthenticationEvents,
  deletePasswordPolicy,
  deletePermission,
  deleteRole,
  deleteUser,
  findPermissionByKey,
  findRoleByKey,
  findSessionById,
  findUserById,
  findUserByNormalizedEmail,
  findUserTokenByHash,
  getPasswordPolicy,
  insertAuthenticationEvent,
  insertMfaRecoveryCodes,
  insertPasswordHistory,
  insertPasswordPolicy,
  type InsertPasswordPolicyInput,
  insertPermission,
  insertRole,
  insertRolePermission,
  insertSession,
  insertUser,
  insertUserRole,
  insertUserToken,
  deleteRecoveryCodesForUser,
  listAuthenticationEvents,
  listPasswordHistoryHashes,
  listPermissionKeysForUser,
  listUnusedRecoveryCodes,
  listUserTokensForUser,
  lockSessionById,
  markRecoveryCodeUsed,
  markUserToken,
  revokePendingUserTokens,
  revokeSession,
  revokeSessionsForUser,
  rotateSessionToken,
  setUserEmailVerified,
  setUserMfa,
  setUserPassword,
  setUserStatus,
  updateUserLoginState,
  type AuthenticationEventRow,
  type InsertAuthEventInput,
  type InsertSessionInput,
  type InsertUserInput,
  type InsertUserRoleInput,
  type InsertUserTokenInput,
  type MfaRecoveryCodeRow,
  type PasswordPolicyRow,
  type PermissionRow,
  type RoleRow,
  type SessionRow,
  type UserRoleRow,
  type UserRow,
  type UserTokenRow,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import { isPasswordExpired, toPolicyView } from "./password-policy.js";

/**
 * Persistence seam for the auth surface (P1-T4): every identity/access
 * table read + write (`03` §3) inside `withTenant()` — the ONLY data
 * path (adr/0007 cond 6). Lives in `shared/` for the same reason the
 * T2 probe does: the driver denylist bars `platform/` from
 * `@myofficehrm/db-business`, so query orchestration stays here beside
 * the executor while `platform/auth/` services carry the policy.
 *
 * Methods take the ambient tenant from `TenantContext` — requests get
 * it from the resolution middleware, jobs re-establish via `run()`
 * (adr/0007 cond 11).
 *
 * `recordEvent` deliberately commits in its own transaction: an
 * `AuthenticationEvent` is telemetry about an attempt, not part of the
 * operation's atomic unit — a failed login must leave its event behind.
 */
@Injectable()
export class AuthRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  // ── Users ───────────────────────────────────────────────────────────

  findUserByNormalizedEmail(
    normalizedEmail: string,
  ): Promise<UserRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      findUserByNormalizedEmail(tx, normalizedEmail),
    );
  }

  findUserById(userId: string): Promise<UserRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) => findUserById(tx, userId));
  }

  createUser(input: InsertUserInput): Promise<UserRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertUser(tx, tenantId, input),
    );
  }

  updateLoginState(
    userId: string,
    patch: Parameters<typeof updateUserLoginState>[2],
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      updateUserLoginState(tx, userId, patch),
    );
  }

  setPassword(
    userId: string,
    passwordHash: string,
    changedAt: Date,
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      setUserPassword(tx, userId, passwordHash, changedAt),
    );
  }

  setStatus(userId: string, status: string): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      setUserStatus(tx, userId, status),
    );
  }

  setEmailVerified(userId: string, at: Date): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      setUserEmailVerified(tx, userId, at),
    );
  }

  /** Cascades user-scoped children; telemetry rows survive (03 §3). */
  deleteUser(userId: string): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) => deleteUser(tx, userId));
  }

  setMfa(
    userId: string,
    patch: { mfaEnabled: boolean; totpSecret: string | null },
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      setUserMfa(tx, userId, patch),
    );
  }

  // ── Password policy + history ───────────────────────────────────────

  getPasswordPolicy(): Promise<PasswordPolicyRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) => getPasswordPolicy(tx));
  }

  createPasswordPolicy(
    input: InsertPasswordPolicyInput,
  ): Promise<PasswordPolicyRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertPasswordPolicy(tx, tenantId, input),
    );
  }

  deletePasswordPolicy(): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) => deletePasswordPolicy(tx));
  }

  addPasswordHistory(userId: string, passwordHash: string): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertPasswordHistory(tx, tenantId, userId, passwordHash),
    );
  }

  listRecentPasswordHashes(userId: string, limit: number): Promise<string[]> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      listPasswordHistoryHashes(tx, userId, limit),
    );
  }

  // ── Sessions ────────────────────────────────────────────────────────

  createSession(input: InsertSessionInput): Promise<SessionRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertSession(tx, tenantId, input),
    );
  }

  findSession(sessionId: string): Promise<SessionRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      findSessionById(tx, sessionId),
    );
  }

  /**
   * The rotation transaction (`13` §4, `03` §3): the session row is
   * `FOR UPDATE`-locked, the presented hash compared, and then —
   * atomically — either rotated (reuse of the NEW secret only) or the
   * whole family revoked on mismatch. The `outcome` callback runs inside
   * the lock so the caller's decision and the write are one commit.
   */
  rotateSession<T>(
    sessionId: string,
    fn: (session: SessionRow | undefined) => {
      action: "rotate" | "revoke" | "none";
      newRefreshTokenHash?: string;
      revokeReason?: string;
      now: Date;
      result: T;
    },
  ): Promise<T> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const session = await lockSessionById(tx, sessionId);
      const decision = fn(session);
      if (
        decision.action === "rotate" &&
        decision.newRefreshTokenHash !== undefined
      ) {
        await rotateSessionToken(tx, sessionId, {
          refreshTokenHash: decision.newRefreshTokenHash,
          lastUsedAt: decision.now,
        });
      } else if (
        decision.action === "revoke" &&
        decision.revokeReason !== undefined
      ) {
        await revokeSession(tx, sessionId, decision.revokeReason, decision.now);
      }
      return decision.result;
    });
  }

  revokeSession(sessionId: string, reason: string, at: Date): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      revokeSession(tx, sessionId, reason, at),
    );
  }

  revokeUserSessions(
    userId: string,
    reason: string,
    at: Date,
    options?: { exceptSessionId?: string },
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      revokeSessionsForUser(tx, userId, reason, at, options),
    );
  }

  /**
   * The guard's per-request read — session liveness + user + permission
   * set + policy in ONE transaction (`07` §2 enforcement). Returns
   * `undefined` when the session is dead (revoked/expired/unknown) or
   * the user is not `active` — the guard maps that to 401.
   */
  loadPrincipal(sessionId: string): Promise<
    | {
        session: SessionRow;
        user: UserRow;
        permissions: string[];
        passwordChangeRequired: boolean;
      }
    | undefined
  > {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const session = await findSessionById(tx, sessionId);
      if (
        session === undefined ||
        session.revokedAt !== null ||
        session.expiresAt.getTime() <= Date.now()
      ) {
        return undefined;
      }
      const user = await findUserById(tx, session.userId);
      if (user === undefined || user.status !== "active") return undefined;
      const [permissionKeys, policyRow] = await Promise.all([
        listPermissionKeysForUser(tx, user.id),
        getPasswordPolicy(tx),
      ]);
      return {
        session,
        user,
        permissions: permissionKeys,
        passwordChangeRequired: isPasswordExpired(
          user.lastPasswordChangeAt,
          toPolicyView(policyRow),
          new Date(),
        ),
      };
    });
  }

  // ── UserTokens ──────────────────────────────────────────────────────

  createUserToken(input: InsertUserTokenInput): Promise<UserTokenRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertUserToken(tx, tenantId, input),
    );
  }

  findUserTokenByHash(tokenHash: string): Promise<UserTokenRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      findUserTokenByHash(tx, tokenHash),
    );
  }

  /** A user's token rows (admin view / spec assertions) — newest first. */
  listUserTokensForUser(
    userId: string,
    type?: string,
  ): Promise<UserTokenRow[]> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      listUserTokensForUser(tx, userId, type),
    );
  }

  markUserToken(
    tokenId: string,
    patch: { status: string; usedAt?: Date; acceptedAt?: Date },
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      markUserToken(tx, tokenId, patch),
    );
  }

  revokePendingUserTokens(
    userId: string,
    type: string,
    at: Date,
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      revokePendingUserTokens(tx, userId, type, at),
    );
  }

  // ── AuthenticationEvent ─────────────────────────────────────────────

  /**
   * Request-shaped event write — services call this so every attempt
   * lands a row without re-deriving the ip/userAgent plumbing at each
   * call site.
   */
  recordAuthEvent(input: {
    eventType: string;
    success: boolean;
    meta: { ip?: string; userAgent?: string };
    failureReason?: string;
    userId?: string;
  }): Promise<void> {
    return this.recordEvent({
      ...(input.userId === undefined ? {} : { userId: input.userId }),
      eventType: input.eventType,
      success: input.success,
      ...(input.failureReason === undefined
        ? {}
        : { failureReason: input.failureReason }),
      ...(input.meta.ip === undefined ? {} : { ip: input.meta.ip }),
      ...(input.meta.userAgent === undefined
        ? {}
        : { userAgent: input.meta.userAgent }),
    });
  }

  recordEvent(input: InsertAuthEventInput): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertAuthenticationEvent(tx, tenantId, input),
    );
  }

  listEvents(filter?: {
    userId?: string;
    eventType?: string;
  }): Promise<AuthenticationEventRow[]> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      listAuthenticationEvents(tx, filter),
    );
  }

  /** Purge the context tenant's telemetry — fixture/retention cleanup. */
  deleteAllEvents(): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      deleteAuthenticationEvents(tx),
    );
  }

  // ── RBAC ────────────────────────────────────────────────────────────

  permissionKeysForUser(userId: string): Promise<string[]> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      listPermissionKeysForUser(tx, userId),
    );
  }

  findRoleByKey(key: string): Promise<RoleRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) => findRoleByKey(tx, key));
  }

  createRole(input: {
    key: string;
    name: string;
    isSystem?: boolean;
  }): Promise<RoleRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertRole(tx, tenantId, input),
    );
  }

  findPermissionByKey(key: string): Promise<PermissionRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      findPermissionByKey(tx, key),
    );
  }

  createPermission(input: {
    key: string;
    description?: string;
  }): Promise<PermissionRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertPermission(tx, tenantId, input),
    );
  }

  grantPermissionToRole(roleId: string, permissionId: string): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertRolePermission(tx, tenantId, { roleId, permissionId }),
    );
  }

  assignUserRole(input: InsertUserRoleInput): Promise<UserRoleRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertUserRole(tx, tenantId, input),
    );
  }

  /** Cascades role_permissions + user_roles. */
  deleteRole(roleId: string): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) => deleteRole(tx, roleId));
  }

  /** Cascades role_permissions. */
  deletePermission(permissionId: string): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      deletePermission(tx, permissionId),
    );
  }

  // ── MfaRecoveryCode ─────────────────────────────────────────────────

  insertRecoveryCodes(userId: string, codeHashes: string[]): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertMfaRecoveryCodes(tx, tenantId, userId, codeHashes),
    );
  }

  listUnusedRecoveryCodes(userId: string): Promise<MfaRecoveryCodeRow[]> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      listUnusedRecoveryCodes(tx, userId),
    );
  }

  markRecoveryCodeUsed(codeId: string, at: Date): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      markRecoveryCodeUsed(tx, codeId, at),
    );
  }

  deleteRecoveryCodes(userId: string): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      deleteRecoveryCodesForUser(tx, userId),
    );
  }
}
