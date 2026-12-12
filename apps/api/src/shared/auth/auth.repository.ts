import { randomUUID } from "node:crypto";

import { Inject, Injectable } from "@nestjs/common";

import {
  deleteAuthenticationEvents,
  deletePasswordPolicy,
  deletePermission,
  deleteRole,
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
  listRoleKeysForUser,
  listScopedUserGrants,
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
  setUserMfaEnabled,
  setUserPassword,
  setUserStatus,
  setUserTotpSecretIfMatch,
  SYSTEM_PRINCIPAL_ID,
  updateUserLoginState,
  type AuthenticationEventRow,
  type BusinessTx,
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
  type UserStatus,
  type UserTokenRow,
} from "@myofficehrm/db-business";

import type { AuditEntryInput } from "../audit/audit-writer.js";
import { AuditWriter } from "../audit/audit-writer.js";
import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import { isPasswordExpired, toPolicyView } from "./password-policy.js";
import type { ScopedGrant } from "./principal.js";
import { isInteractiveUser, type InteractiveUserRow } from "./rows.js";

type MutableScopedGrant = Omit<ScopedGrant, "keys"> & { keys: Set<string> };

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
    @Inject(AuditWriter) private readonly audit: AuditWriter,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private actorForAudit(audit: AuditEntryInput | undefined): string | null {
    return (
      audit?.actorId ??
      (audit?.actorType === "system_job" ? SYSTEM_PRINCIPAL_ID : null)
    );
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

  setStatus(userId: string, status: UserStatus): Promise<void> {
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

  setMfa(
    userId: string,
    patch: { mfaEnabled: boolean; totpSecret: string | null },
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      setUserMfa(tx, userId, patch),
    );
  }

  /**
   * The lazy v1→dek1 ciphertext migration write (P2-T4). Compare-and-
   * set on `totpSecret` ONLY — the flag/recovery codes are never
   * touched, and the update lands only while the stored ciphertext is
   * still the legacy value the caller decrypted. `false` = a concurrent
   * enrollment/confirm rewrote the row; the migration defers (the row
   * may already be dek1 or a brand-new enrollment — either way the
   * caller must re-read before trusting its plaintext).
   */
  migrateTotpSecret(
    userId: string,
    expected: string,
    next: string,
  ): Promise<boolean> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      setUserTotpSecretIfMatch(tx, userId, expected, next),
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
        if (session === undefined) {
          throw new Error("rotateSession: rotate decision without a session");
        }
        await rotateSessionToken(
          tx,
          sessionId,
          {
            refreshTokenHash: decision.newRefreshTokenHash,
            lastUsedAt: decision.now,
          },
          session.userId,
        );
      } else if (
        decision.action === "revoke" &&
        decision.revokeReason !== undefined
      ) {
        if (session === undefined) {
          throw new Error("rotateSession: revoke decision without a session");
        }
        await revokeSession(
          tx,
          sessionId,
          decision.revokeReason,
          decision.now,
          session.userId,
        );
      }
      return decision.result;
    });
  }

  revokeSession(
    sessionId: string,
    reason: string,
    at: Date,
    actorId?: string,
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const actor = actorId ?? (await findSessionById(tx, sessionId))?.userId;
      if (actor === undefined) {
        throw new Error("revokeSession: cannot stamp an unknown session actor");
      }
      await revokeSession(tx, sessionId, reason, at, actor);
    });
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
        user: InteractiveUserRow;
        permissions: string[];
        roles: string[];
        grants: ScopedGrant[];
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
      if (
        user === undefined ||
        user.status !== "active" ||
        !isInteractiveUser(user)
      ) {
        return undefined;
      }
      const [permissionKeys, roleKeys, grantRows, policyRow] =
        await Promise.all([
          listPermissionKeysForUser(tx, user.id),
          listRoleKeysForUser(tx, user.id),
          listScopedUserGrants(tx, user.id),
          getPasswordPolicy(tx),
        ]);
      // Fold the flat (binding × permission) join rows into one grant
      // per user_roles binding — the principal's scope descriptor.
      const grants = new Map<string, MutableScopedGrant>();
      for (const row of grantRows) {
        let grant = grants.get(row.userRoleId);
        if (grant === undefined) {
          grant = {
            roleKey: row.roleKey,
            keys: new Set(),
            scopeType: row.scopeType,
            scopeDepartmentId: row.scopeDepartmentId,
            scopeLocationId: row.scopeLocationId,
            scopeManagerId: row.scopeManagerId,
            scopeGroupId: row.scopeGroupId,
          };
          grants.set(row.userRoleId, grant);
        }
        if (row.permissionKey !== null) grant.keys.add(row.permissionKey);
      }
      return {
        session,
        user,
        permissions: permissionKeys,
        roles: roleKeys,
        grants: [...grants.values()],
        passwordChangeRequired: isPasswordExpired(
          user.lastPasswordChangeAt,
          toPolicyView(policyRow),
          new Date(),
        ),
      };
    });
  }

  /**
   * The async-job principal reconstruction (workflow-reporting §14.1):
   * a queued export executes AS the requesting user at EXECUTION time —
   * permissions revoked between request and run correctly narrow the
   * export. No session check: the job is server-side work authorized at
   * mint time, but row/field shaping is the user's live grant set. An
   * inactive/deleted user yields undefined → the export fails honestly.
   */
  loadPrincipalForUser(userId: string): Promise<
    | {
        user: UserRow;
        permissions: string[];
        roles: string[];
        grants: ScopedGrant[];
      }
    | undefined
  > {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const user = await findUserById(tx, userId);
      if (user === undefined || user.status !== "active") return undefined;
      const [permissionKeys, roleKeys, grantRows] = await Promise.all([
        listPermissionKeysForUser(tx, user.id),
        listRoleKeysForUser(tx, user.id),
        listScopedUserGrants(tx, user.id),
      ]);
      const grants = new Map<string, MutableScopedGrant>();
      for (const row of grantRows) {
        let grant = grants.get(row.userRoleId);
        if (grant === undefined) {
          grant = {
            roleKey: row.roleKey,
            keys: new Set(),
            scopeType: row.scopeType,
            scopeDepartmentId: row.scopeDepartmentId,
            scopeLocationId: row.scopeLocationId,
            scopeManagerId: row.scopeManagerId,
            scopeGroupId: row.scopeGroupId,
          };
          grants.set(row.userRoleId, grant);
        }
        if (row.permissionKey !== null) grant.keys.add(row.permissionKey);
      }
      return {
        user,
        permissions: permissionKeys,
        roles: roleKeys,
        grants: [...grants.values()],
      };
    });
  }

  // ── Audited compound units (P1-T7) ────────────────────────────────────
  // The audit row commits or rolls back WITH the state change it
  // records — post-commit emission would leave kill-window gaps:
  // writes that succeeded but were never audited. Each method here is
  // the FULL atomic unit for its flow (password+history+revoke+consume
  // + audit) — the audit param is required precisely so an unaudited
  // credential path cannot be assembled by omission.

  /**
   * The credential-change unit — `changePassword`/`resetPassword`: new
   * password + prior hash into history + every session revoked
   * (`credential-change`; `exceptSessionId` keeps the changing session
   * alive on user-initiated change) + the single-use token consumed +
   * the `user.password.*` audit row. A token consumed outside this tx
   * would be replayable; a session revoked in a second commit would be
   * an orphan window.
   */
  applyCredentialChange(input: {
    userId: string;
    newPasswordHash: string;
    previousPasswordHash: string;
    at: Date;
    exceptSessionId?: string;
    consumeToken?: { tokenId: string; acceptedAt?: Date };
    audit: AuditEntryInput;
  }): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await setUserPassword(
        tx,
        input.userId,
        input.newPasswordHash,
        input.at,
        input.userId,
      );
      await insertPasswordHistory(
        tx,
        tenantId,
        input.userId,
        input.previousPasswordHash,
      );
      await revokeSessionsForUser(
        tx,
        input.userId,
        "credential-change",
        input.at,
        {
          ...(input.exceptSessionId === undefined
            ? {}
            : { exceptSessionId: input.exceptSessionId }),
          actorId: input.userId,
        },
      );
      if (input.consumeToken !== undefined) {
        await markUserToken(
          tx,
          input.consumeToken.tokenId,
          {
            status: "used",
            usedAt: input.at,
            ...(input.consumeToken.acceptedAt === undefined
              ? {}
              : { acceptedAt: input.consumeToken.acceptedAt }),
          },
          input.userId,
        );
      }
      await this.audit.append(tx, tenantId, input.audit);
    });
  }

  /**
   * The seeded-admin completion unit (`completeInvitedUser`): real
   * credential + `invited → active` + `emailVerifiedAt` + every session
   * revoked + the bound invite consumed + the `user.invite.accept`
   * audit row. The placeholder hash is NOT written to history — it was
   * never a real credential.
   */
  applyInvitedUserActivation(input: {
    userId: string;
    newPasswordHash: string;
    at: Date;
    consumeToken: { tokenId: string; acceptedAt?: Date };
    audit: AuditEntryInput;
  }): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await setUserPassword(
        tx,
        input.userId,
        input.newPasswordHash,
        input.at,
        input.userId,
      );
      await setUserStatus(tx, input.userId, "active", input.userId);
      await setUserEmailVerified(tx, input.userId, input.at, input.userId);
      await revokeSessionsForUser(
        tx,
        input.userId,
        "credential-change",
        input.at,
        {
          actorId: input.userId,
        },
      );
      await markUserToken(
        tx,
        input.consumeToken.tokenId,
        {
          status: "used",
          usedAt: input.at,
          ...(input.consumeToken.acceptedAt === undefined
            ? {}
            : { acceptedAt: input.consumeToken.acceptedAt }),
        },
        input.userId,
      );
      await this.audit.append(tx, tenantId, input.audit);
    });
  }

  /**
   * The email-addressed invite-accept unit: the new `active` user row +
   * the invite consumed + the `user.invite.accept` audit row — the user
   * and the token use land in one commit or neither does.
   */
  createUserFromInvite(
    input: InsertUserInput,
    consumeToken: { tokenId: string; at: Date },
    audit: AuditEntryInput,
  ): Promise<UserRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const userId = input.id ?? randomUUID();
      const user = await insertUser(tx, tenantId, {
        ...input,
        id: userId,
        createdBy: input.createdBy ?? userId,
      });
      await markUserToken(
        tx,
        consumeToken.tokenId,
        {
          status: "used",
          usedAt: consumeToken.at,
          acceptedAt: consumeToken.at,
        },
        user.id,
      );
      await this.audit.append(tx, tenantId, {
        ...audit,
        entityId: user.id,
      });
      return user;
    });
  }

  /**
   * The email-verify unit: `emailVerifiedAt` + the token consumed +
   * the `user.email.verified` audit row.
   */
  applyEmailVerified(input: {
    userId: string;
    at: Date;
    consumeTokenId: string;
    audit: AuditEntryInput;
  }): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await setUserEmailVerified(tx, input.userId, input.at, input.userId);
      await markUserToken(
        tx,
        input.consumeTokenId,
        {
          status: "used",
          usedAt: input.at,
        },
        input.userId,
      );
      await this.audit.append(tx, tenantId, input.audit);
    });
  }

  /**
   * The MFA-enrollment unit: encrypted secret on the user row + the
   * recovery-code set replaced + the `user.mfa.enrolled` audit row —
   * an enrollment that commits without its codes (or its audit) is a
   * lockout waiting to happen.
   */
  applyMfaEnrollment(input: {
    userId: string;
    totpSecret: string;
    codeHashes: string[];
    audit: AuditEntryInput;
  }): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await setUserMfa(tx, input.userId, {
        mfaEnabled: false,
        totpSecret: input.totpSecret,
      });
      await deleteRecoveryCodesForUser(tx, input.userId);
      await insertMfaRecoveryCodes(
        tx,
        tenantId,
        input.userId,
        input.codeHashes,
      );
      await this.audit.append(tx, tenantId, input.audit);
    });
  }

  /**
   * The MFA-confirm unit: `mfaEnabled` flips + the `user.mfa.enabled`
   * audit row. The write touches ONLY the flag — the ciphertext column
   * is never part of this commit, so a confirm can never resurrect a
   * stale secret over a concurrent re-enrollment/migration.
   */
  applyMfaEnabled(userId: string, audit: AuditEntryInput): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await setUserMfaEnabled(tx, userId, true);
      await this.audit.append(tx, tenantId, audit);
    });
  }

  /**
   * Token issuance — revoke pending same-type tokens + insert + audit
   * in one tx (the re-issue rule can't split from the issuance it
   * supersedes). `revokeFor` scopes the revoke: `{userId, type}` for
   * user-bound flows; omit for the email-addressed admin invite
   * (nothing pending can exist for a user that isn't created yet).
   */
  issueUserToken(
    input: InsertUserTokenInput,
    audit: AuditEntryInput,
    revokeFor?: { userId: string; type: string; at: Date },
  ): Promise<UserTokenRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      if (revokeFor !== undefined) {
        await revokePendingUserTokens(
          tx,
          revokeFor.userId,
          revokeFor.type,
          revokeFor.at,
          audit.actorId ??
            (audit.actorType === "system_job"
              ? SYSTEM_PRINCIPAL_ID
              : revokeFor.userId),
        );
      }
      const actorId =
        audit.actorId ??
        (audit.actorType === "system_job" ? SYSTEM_PRINCIPAL_ID : input.userId);
      const row = await insertUserToken(tx, tenantId, {
        ...input,
        createdBy: input.createdBy ?? actorId ?? null,
      });
      await this.audit.append(tx, tenantId, { ...audit, entityId: row.id });
      return row;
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
    audit?: AuditEntryInput,
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await markUserToken(
        tx,
        tokenId,
        patch,
        audit?.actorId ??
          (audit?.actorType === "user" ? audit.actorId : undefined) ??
          SYSTEM_PRINCIPAL_ID,
      );
      if (audit !== undefined) {
        await this.audit.append(tx, tenantId, { ...audit, entityId: tokenId });
      }
    });
  }

  revokePendingUserTokens(
    userId: string,
    type: string,
    at: Date,
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      revokePendingUserTokens(tx, userId, type, at, SYSTEM_PRINCIPAL_ID),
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

  /**
   * P2-T9 — the job-side principal: reassembles the same authority a
   * request-time guard would attach (permissions + roles + folded
   * `user_roles` grant descriptors) for a user id with no session —
   * the access JWT carries identity only, so a background job that
   * runs "as" an actor resolves authority live, identically.
   * `sessionId`/`tenantId`/`user` stubs satisfy the {@link AuthPrincipal}
   * shape; the caller's TenantContext carries the real tenant.
   */
  async principalForUserTx(
    tx: BusinessTx,
    userId: string,
  ): Promise<
    | {
        permissions: Set<string>;
        roles: Set<string>;
        grants: ScopedGrant[];
      }
    | undefined
  > {
    const user = await findUserById(tx, userId);
    if (user === undefined || user.status !== "active") return undefined;
    const [permissionKeys, roleKeys, grantRows] = await Promise.all([
      listPermissionKeysForUser(tx, user.id),
      listRoleKeysForUser(tx, user.id),
      listScopedUserGrants(tx, user.id),
    ]);
    const grants = new Map<string, MutableScopedGrant>();
    for (const row of grantRows) {
      let grant = grants.get(row.userRoleId);
      if (grant === undefined) {
        grant = {
          roleKey: row.roleKey,
          keys: new Set(),
          scopeType: row.scopeType,
          scopeDepartmentId: row.scopeDepartmentId,
          scopeLocationId: row.scopeLocationId,
          scopeManagerId: row.scopeManagerId,
          scopeGroupId: row.scopeGroupId,
        };
        grants.set(row.userRoleId, grant);
      }
      if (row.permissionKey !== null) grant.keys.add(row.permissionKey);
    }
    return {
      permissions: new Set(permissionKeys),
      roles: new Set(roleKeys),
      grants: [...grants.values()],
    };
  }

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

  createRole(
    input: {
      key: string;
      name: string;
      isSystem?: boolean;
    },
    audit?: AuditEntryInput,
  ): Promise<RoleRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const row = await insertRole(tx, tenantId, {
        ...input,
        createdBy: this.actorForAudit(audit),
      });
      if (audit !== undefined) {
        await this.audit.append(tx, tenantId, { ...audit, entityId: row.id });
      }
      return row;
    });
  }

  findPermissionByKey(key: string): Promise<PermissionRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      findPermissionByKey(tx, key),
    );
  }

  createPermission(
    input: {
      key: string;
      description?: string;
    },
    audit?: AuditEntryInput,
  ): Promise<PermissionRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const row = await insertPermission(tx, tenantId, {
        ...input,
        createdBy: this.actorForAudit(audit),
      });
      if (audit !== undefined) {
        await this.audit.append(tx, tenantId, { ...audit, entityId: row.id });
      }
      return row;
    });
  }

  grantPermissionToRole(
    roleId: string,
    permissionId: string,
    audit?: AuditEntryInput,
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await insertRolePermission(tx, tenantId, {
        roleId,
        permissionId,
        createdBy: this.actorForAudit(audit),
      });
      if (audit !== undefined) {
        await this.audit.append(tx, tenantId, { ...audit, entityId: roleId });
      }
    });
  }

  assignUserRole(
    input: InsertUserRoleInput,
    audit?: AuditEntryInput,
  ): Promise<UserRoleRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const row = await insertUserRole(tx, tenantId, {
        ...input,
        createdBy: input.createdBy ?? this.actorForAudit(audit),
      });
      if (audit !== undefined) {
        await this.audit.append(tx, tenantId, { ...audit, entityId: row.id });
      }
      return row;
    });
  }

  /** Cascades role_permissions + user_roles. */
  deleteRole(roleId: string, audit?: AuditEntryInput): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await deleteRole(tx, roleId);
      if (audit !== undefined) {
        await this.audit.append(tx, tenantId, { ...audit, entityId: roleId });
      }
    });
  }

  /** Cascades role_permissions. */
  deletePermission(
    permissionId: string,
    audit?: AuditEntryInput,
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await deletePermission(tx, permissionId);
      if (audit !== undefined) {
        await this.audit.append(tx, tenantId, {
          ...audit,
          entityId: permissionId,
        });
      }
    });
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

  markRecoveryCodeUsed(
    codeId: string,
    at: Date,
    actorId: string,
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      markRecoveryCodeUsed(tx, codeId, at, actorId),
    );
  }

  deleteRecoveryCodes(userId: string): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      deleteRecoveryCodesForUser(tx, userId),
    );
  }

  // ── Tx-parameterized seam (P2-T9 §7.4) ─────────────────────────────
  //
  // The import's `sendInvite` row must land `users` + `user_tokens` +
  // `employee.user_id` INSIDE the row's single transaction — the
  // standard methods above each open their own `withTenant` (a second
  // connection = non-atomic), so these variants ride the caller's tx.

  findUserByNormalizedEmailInTx(tx: BusinessTx, normalizedEmail: string) {
    return findUserByNormalizedEmail(tx, normalizedEmail);
  }
  insertUserInTx(tx: BusinessTx, input: InsertUserInput) {
    return insertUser(tx, this.tenantId(), input);
  }
  insertUserTokenInTx(tx: BusinessTx, input: InsertUserTokenInput) {
    return insertUserToken(tx, this.tenantId(), input);
  }
  /** P2-T9 spec seam — the invite assertion reads the minted token
   *  set inside the fixture tx. */
  listUserTokensForUserInTx(tx: BusinessTx, userId: string) {
    return listUserTokensForUser(tx, userId);
  }

  revokePendingUserTokensInTx(
    tx: BusinessTx,
    userId: string,
    type: string,
    at: Date,
    actorId: string = SYSTEM_PRINCIPAL_ID,
  ) {
    return revokePendingUserTokens(tx, userId, type, at, actorId);
  }
}
