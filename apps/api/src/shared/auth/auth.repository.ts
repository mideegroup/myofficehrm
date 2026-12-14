import { Inject, Injectable } from "@nestjs/common";

import {
  deleteAuthenticationEvents,
  deletePermission,
  deleteRole,
  deleteSecurityPolicy,
  findPermissionByKey,
  findRoleByKey,
  findSessionById,
  findUserById,
  findUserByNormalizedEmail,
  findUserTokenByHash,
  getSecurityPolicy,
  insertAuthenticationEvent,
  insertPermission,
  insertRole,
  insertRolePermission,
  insertSecurityPolicy,
  insertSession,
  insertUser,
  insertUserRole,
  insertUserToken,
  listAuthenticationEvents,
  listPermissionKeysForUser,
  listRoleKeysForUser,
  listScopedUserGrants,
  listSessionsForUser,
  listUserTokensForUser,
  lockUserById,
  markUserToken,
  revokePendingUserTokens,
  revokeSession,
  revokeSessionsForUser,
  setUserStatus,
  SYSTEM_PRINCIPAL_ID,
  touchSession,
  updateSecurityPolicy,
  type AuthenticationEventRow,
  type AuthenticationEventType,
  type BusinessTx,
  type InsertAuthEventInput,
  type InsertSecurityPolicyInput,
  type InsertSessionInput,
  type InsertUserInput,
  type InsertUserRoleInput,
  type InsertUserTokenInput,
  type PermissionRow,
  type RoleRow,
  type SecurityPolicyPatch,
  type SecurityPolicyRow,
  type SessionRevokedReason,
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
import {
  toSecurityPolicyView,
  type SecurityPolicyView,
} from "./password-policy.js";
import type { ScopedGrant } from "./principal.js";
import { isInteractiveUser, type InteractiveUserRow } from "./rows.js";

type MutableScopedGrant = Omit<ScopedGrant, "keys"> & { keys: Set<string> };

export type PrincipalStatusChangeOutcome =
  | { kind: "missing" }
  | { kind: "unchanged"; user: UserRow }
  | { kind: "invalid"; user: UserRow }
  | { kind: "changed"; user: UserRow; previousStatus: UserStatus };

/** Guard touch throttle — a busy tab must not write per request. */
const SESSION_TOUCH_THROTTLE_MS = 60_000;

/**
 * Persistence seam for the TENANT side of auth (P1-T4, adr/0008): the
 * principal (`business.users`), the tenant session, the invite token,
 * the tenant SecurityPolicy, RBAC, and tenant-entry telemetry — all
 * inside `withTenant()` (adr/0007 cond 6). Credentials, platform
 * sessions and recovery codes are the catalog Account's
 * (`catalog/accounts`) — nothing here reads or writes them.
 *
 * Methods take the ambient tenant from `TenantContext` — requests get
 * it from the resolution middleware, jobs re-establish via `run()`
 * (adr/0007 cond 11). `recordEvent` deliberately commits in its own
 * transaction: an `AuthenticationEvent` is telemetry about an attempt,
 * not part of the operation's atomic unit.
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

  // ── Principals ──────────────────────────────────────────────────────

  /** Contact-email lookup (D20) — invite dedupe, never sign-in. */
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

  setStatus(
    userId: string,
    status: UserStatus,
    actorId?: string,
  ): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      await setUserStatus(tx, userId, status, actorId);
    });
  }

  /**
   * The principal status transition unit — ONE tenant transaction: lock the
   * principal, re-read its current state, validate the lifecycle transition,
   * revoke dependent sessions/invitations, write the status, and record the
   * auth event with the ACTING principal as `createdBy` (`userId` remains the
   * subject). The row lock is the race control: a concurrent revocation
   * commits before a blocked reactivation reads state, so a stale read can
   * never reverse terminal revocation.
   *
   * Lifecycle rules (adr/0009 + invite lifecycle):
   *  - `revoked` is terminal;
   *  - an `invited` principal may only be revoked here — activation belongs
   *    to invite acceptance, and disabling it would be irreversible;
   *  - `active` requires a linked Account (`users_active_account_check`).
   */
  changePrincipalStatus(input: {
    userId: string;
    status: "active" | "disabled" | "revoked";
    actorId: string;
    meta: { ip?: string; userAgent?: string };
  }): Promise<PrincipalStatusChangeOutcome> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const now = new Date();
      const target = await lockUserById(tx, input.userId);
      if (target === undefined) return { kind: "missing" };
      if (target.status === input.status) {
        return { kind: "unchanged", user: target };
      }
      if (
        target.status === "revoked" ||
        (target.status === "invited" && input.status !== "revoked") ||
        (input.status === "active" && target.platformUserId === null)
      ) {
        return { kind: "invalid", user: target };
      }

      if (input.status !== "active") {
        await revokeSessionsForUser(
          tx,
          target.id,
          "principal-revoked",
          now,
          input.actorId,
        );
        await revokePendingUserTokens(tx, target.id, now, input.actorId);
      }
      const updated = await setUserStatus(
        tx,
        target.id,
        input.status,
        input.actorId,
      );
      if (updated === undefined) {
        throw new Error("principal status transition lost a locked row");
      }
      await insertAuthenticationEvent(tx, tenantId, {
        userId: target.id,
        eventType: "principal-status-change",
        success: true,
        failureReason: `${target.status}->${input.status}`,
        ...(input.meta.ip === undefined ? {} : { ip: input.meta.ip }),
        ...(input.meta.userAgent === undefined
          ? {}
          : { userAgent: input.meta.userAgent }),
        createdBy: input.actorId,
      });
      return {
        kind: "changed",
        user: updated,
        previousStatus: target.status,
      };
    });
  }

  // ── SecurityPolicy (the tenant ENTRY policy) ────────────────────────

  getSecurityPolicy(): Promise<SecurityPolicyRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) => getSecurityPolicy(tx));
  }

  createSecurityPolicy(
    input: InsertSecurityPolicyInput,
  ): Promise<SecurityPolicyRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      insertSecurityPolicy(tx, tenantId, input),
    );
  }

  /** Tenant-admin edit — the policy write + its audit row, one commit. */
  updateSecurityPolicy(
    patch: SecurityPolicyPatch,
    audit: AuditEntryInput & { actorId: string },
  ): Promise<SecurityPolicyRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const row = await updateSecurityPolicy(tx, patch, audit.actorId);
      if (row !== undefined) {
        await this.audit.append(tx, tenantId, { ...audit, entityId: row.id });
      }
      return row;
    });
  }

  deleteSecurityPolicy(): Promise<void> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) => deleteSecurityPolicy(tx));
  }

  // ── Tenant sessions ─────────────────────────────────────────────────

  /** Direct insert — fixtures; product entry goes through
   *  `TenantAccessRepository.enterTenant` (create-or-reuse). */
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

  /** The admin "active sessions" view (07 §1) — newest first. */
  listSessionsForUser(userId: string): Promise<SessionRow[]> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      listSessionsForUser(tx, userId),
    );
  }

  /**
   * Revoke ONE tenant session (this tenant only — adr/0008: the
   * person's platform session and other tenants are untouched) + the
   * `tenant-session-revoke` event, one commit.
   */
  revokeSession(
    sessionId: string,
    reason: SessionRevokedReason,
    actorId: string,
  ): Promise<SessionRow | undefined> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const session = await findSessionById(tx, sessionId);
      if (session === undefined) return undefined;
      await revokeSession(tx, sessionId, reason, new Date(), actorId);
      await insertAuthenticationEvent(tx, tenantId, {
        userId: session.userId,
        eventType: "tenant-session-revoke",
        success: true,
        failureReason: reason,
        createdBy: actorId,
      });
      return session;
    });
  }

  /** Revoke every live tenant session of a principal in THIS tenant. */
  revokeUserSessions(
    userId: string,
    reason: SessionRevokedReason,
    actorId: string = userId,
  ): Promise<number> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const n = await revokeSessionsForUser(
        tx,
        userId,
        reason,
        new Date(),
        actorId,
      );
      if (n > 0) {
        await insertAuthenticationEvent(tx, tenantId, {
          userId,
          eventType: "tenant-session-revoke",
          success: true,
          failureReason: reason,
          createdBy: actorId,
        });
      }
      return n;
    });
  }

  /**
   * The guard's per-request tenant read (`07` §2, adr/0008) — ONE
   * transaction: the tenant session is live (not revoked, not expired,
   * not idle-expired) and bound to exactly the token's principal +
   * platform session; the principal is `active`, interactive, and still
   * bound to the token's Account; then the resolved permission set,
   * roles, grants, and the tenant SecurityPolicy. The idle window
   * slides on a throttled touch. `undefined` → 401.
   */
  loadPrincipal(input: {
    sessionId: string;
    userId: string;
    platformSessionId: string;
    accountId: string;
  }): Promise<
    | {
        session: SessionRow;
        user: InteractiveUserRow;
        permissions: string[];
        roles: string[];
        grants: ScopedGrant[];
        policy: SecurityPolicyView;
      }
    | undefined
  > {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const now = new Date();
      const session = await findSessionById(tx, input.sessionId);
      if (
        session === undefined ||
        session.revokedAt !== null ||
        session.expiresAt.getTime() <= now.getTime() ||
        session.idleExpiresAt.getTime() <= now.getTime() ||
        session.userId !== input.userId ||
        session.platformSessionId !== input.platformSessionId
      ) {
        return undefined;
      }
      const user = await findUserById(tx, session.userId);
      if (
        user === undefined ||
        user.status !== "active" ||
        !isInteractiveUser(user) ||
        user.platformUserId !== input.accountId
      ) {
        return undefined;
      }
      const [permissionKeys, roleKeys, grantRows, policyRow] =
        await Promise.all([
          listPermissionKeysForUser(tx, user.id),
          listRoleKeysForUser(tx, user.id),
          listScopedUserGrants(tx, user.id),
          getSecurityPolicy(tx),
        ]);
      const policy = toSecurityPolicyView(policyRow);
      if (
        session.lastUsedAt === null ||
        now.getTime() - session.lastUsedAt.getTime() >=
          SESSION_TOUCH_THROTTLE_MS
      ) {
        await touchSession(tx, session.id, {
          lastUsedAt: now,
          idleExpiresAt: new Date(
            Math.min(
              now.getTime() + policy.sessionIdleMinutes * 60_000,
              session.expiresAt.getTime(),
            ),
          ),
        });
      }
      return {
        session,
        user,
        permissions: permissionKeys,
        roles: roleKeys,
        grants: foldGrants(grantRows),
        policy,
      };
    });
  }

  /**
   * The async-job principal reconstruction (workflow-reporting §14.1):
   * a queued export executes AS the requesting user at EXECUTION time —
   * permissions revoked between request and run correctly narrow the
   * export. No session check: the job is server-side work authorized at
   * mint time, but row/field shaping is the user's live grant set. An
   * inactive user yields undefined → the export fails honestly.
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
      return {
        user,
        permissions: permissionKeys,
        roles: roleKeys,
        grants: foldGrants(grantRows),
      };
    });
  }

  // ── Invite tokens (tenant-side issue — adr/0008) ────────────────────

  /**
   * Invite issuance — revoke the principal's pending invites + insert +
   * audit in one tx (the re-issue rule can't split from the issuance it
   * supersedes).
   */
  issueUserToken(
    input: InsertUserTokenInput,
    audit: AuditEntryInput,
  ): Promise<UserTokenRow> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const actorId =
        audit.actorId ??
        (audit.actorType === "system_job" ? SYSTEM_PRINCIPAL_ID : input.userId);
      await revokePendingUserTokens(tx, input.userId, new Date(), actorId);
      const row = await insertUserToken(tx, tenantId, {
        ...input,
        createdBy: input.createdBy ?? actorId,
      });
      await this.audit.append(tx, tenantId, { ...audit, entityId: row.id });
      return row;
    });
  }

  /**
   * The tenant-admin invite unit: the `invited` principal (no Account —
   * acceptance links one, adr/0008) + its invite token + the audit row,
   * one commit. An existing still-invited principal for the address is
   * re-issued (one live token), never duplicated.
   */
  inviteNewPrincipal(input: {
    email: string;
    normalizedEmail: string;
    displayName: string;
    tokenHash: string;
    expiresAt: Date;
    invitedBy: string;
    audit: AuditEntryInput;
  }): Promise<{ user: UserRow; token: UserTokenRow }> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, async (tx) => {
      const user =
        (await findUserByNormalizedEmail(tx, input.normalizedEmail)) ??
        (await insertUser(tx, tenantId, {
          email: input.email,
          normalizedEmail: input.normalizedEmail,
          displayName: input.displayName,
          status: "invited",
          createdBy: input.invitedBy,
        }));
      await revokePendingUserTokens(tx, user.id, new Date(), input.invitedBy);
      const token = await insertUserToken(tx, tenantId, {
        userId: user.id,
        email: input.normalizedEmail,
        type: "invite",
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
        invitedBy: input.invitedBy,
      });
      await this.audit.append(tx, tenantId, {
        ...input.audit,
        entityId: token.id,
      });
      await insertAuthenticationEvent(tx, tenantId, {
        userId: user.id,
        eventType: "invite-issue",
        success: true,
        createdBy: input.invitedBy,
      });
      return { user, token };
    });
  }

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

  /** A principal's token rows (admin view / spec assertions). */
  listUserTokensForUser(userId: string): Promise<UserTokenRow[]> {
    const tenantId = this.tenantId();
    return this.executor.withTenant(tenantId, (tx) =>
      listUserTokensForUser(tx, userId),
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
        this.actorForAudit(audit) ?? SYSTEM_PRINCIPAL_ID,
      );
      if (audit !== undefined) {
        await this.audit.append(tx, tenantId, { ...audit, entityId: tokenId });
      }
    });
  }

  // ── AuthenticationEvent (tenant entry) ──────────────────────────────

  /**
   * Request-shaped event write — services call this so every attempt
   * lands a row without re-deriving the ip/userAgent plumbing.
   */
  recordAuthEvent(input: {
    eventType: AuthenticationEventType;
    success: boolean;
    meta: { ip?: string; userAgent?: string };
    failureReason?: string;
    userId?: string;
    /** The acting principal when it differs from the subject (`userId`). */
    actorId?: string | null;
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
      ...(input.actorId === undefined ? {} : { createdBy: input.actorId }),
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
    eventType?: AuthenticationEventType;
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
   * `user_roles` grant descriptors) for a user id with no session.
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
    return {
      permissions: new Set(permissionKeys),
      roles: new Set(roleKeys),
      grants: foldGrants(grantRows),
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
    at: Date,
    actorId: string = SYSTEM_PRINCIPAL_ID,
  ) {
    return revokePendingUserTokens(tx, userId, at, actorId);
  }
}

/** Fold the flat (binding × permission) join rows into one grant per
 *  `user_roles` binding — the principal's scope descriptor. */
function foldGrants(
  grantRows: Awaited<ReturnType<typeof listScopedUserGrants>>,
): ScopedGrant[] {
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
  return [...grants.values()];
}
