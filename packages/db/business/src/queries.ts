import { randomUUID } from "node:crypto";

import { and, count, desc, eq, isNull, ne, sql } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import {
  auditLogs,
  authenticationEvents,
  mfaRecoveryCodes,
  passwordHistory,
  passwordPolicies,
  permissions,
  rolePermissions,
  roles,
  sessions,
  tenantSettings,
  userRoles,
  users,
  userTokens,
} from "./schema.js";

/**
 * Business query functions — the ONLY place drizzle operators are
 * composed for business reads. Domain buckets cannot import
 * `drizzle-orm` (the AGENTS.md driver denylist covers them), so queries
 * live here in the driver-layer package and repositories orchestrate
 * them inside `withTenant()` — the `tx` is already RLS-scoped to the
 * resolved tenant.
 */
export async function countTenantUsers(tx: BusinessTx): Promise<number> {
  const rows = await tx.select({ n: count() }).from(users);
  return rows[0]?.n ?? 0;
}

// ── Users ─────────────────────────────────────────────────────────────

export type UserRow = typeof users.$inferSelect;

export async function findUserByNormalizedEmail(
  tx: BusinessTx,
  normalizedEmail: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .select()
    .from(users)
    .where(eq(users.normalizedEmail, normalizedEmail))
    .limit(1);
  return rows[0];
}

export async function findUserById(
  tx: BusinessTx,
  userId: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .select()
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0];
}

/**
 * `SELECT … FOR UPDATE` — the invite reissue path locks the user row so
 * two runners converging on the same tenant serialize revoke+mint
 * (same pattern as `lockSessionById`): the loser sees the winner's
 * committed pending token and reissues over it — one live token, never
 * two.
 */
export async function lockUserById(
  tx: BusinessTx,
  userId: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .select()
    .from(users)
    .where(eq(users.id, userId))
    .for("update")
    .limit(1);
  return rows[0];
}

export type UserType = "user" | "api_user" | "system_job" | "support";
export type UserStatus = "invited" | "active" | "disabled" | "revoked";

export interface InsertUserInput {
  /** Explicit ids are for deterministic provisioning/test principals. */
  id?: string;
  userType?: UserType;
  /**
   * VALUE reference to the catalog Account — never a cross-domain FK
   * (spec 03 §12). Omitting it on an ACTIVE human principal installs
   * the principal's own pre-release placeholder so the transitional
   * credential model keeps working until PR-C binds real Accounts.
   */
  platformUserId?: string | null;
  isVisible?: boolean;
  /** Tenant contact / invite target — nullable for non-human principals. */
  email?: string | null;
  normalizedEmail?: string | null;
  passwordHash: string;
  displayName: string;
  status: UserStatus;
  emailVerifiedAt?: Date;
  createdBy?: string | null;
}

export async function insertUser(
  tx: BusinessTx,
  tenantId: string,
  input: InsertUserInput,
): Promise<UserRow> {
  const id = input.id ?? randomUUID();
  const userType = input.userType ?? "user";
  const platformUserId =
    input.platformUserId !== undefined
      ? input.platformUserId
      : input.status === "active" &&
          (userType === "user" || userType === "support")
        ? id
        : null;
  const rows = await tx
    .insert(users)
    .values({
      tenantId,
      id,
      userType,
      platformUserId,
      isVisible: input.isVisible ?? true,
      email: input.email ?? null,
      normalizedEmail: input.normalizedEmail ?? null,
      passwordHash: input.passwordHash,
      displayName: input.displayName,
      status: input.status,
      ...(input.emailVerifiedAt === undefined
        ? {}
        : { emailVerifiedAt: input.emailVerifiedAt }),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("users insert returned no row");
  return row;
}

/** Lockout/failed-attempt state + last-access bookkeeping on the User row. */
export async function updateUserLoginState(
  tx: BusinessTx,
  userId: string,
  patch: {
    failedLoginAttempts?: number;
    lockedUntil?: Date | null;
    lastAccessAt?: Date;
  },
  actorId: string = userId,
): Promise<void> {
  await tx
    .update(users)
    .set({
      ...patch,
      rowversion: sql`${users.rowversion} + 1`,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

/**
 * Writes the new hash + `lastPasswordChangeAt`; `changedAt` is explicit so
 * tests/backfills can place it (policy expiry is evaluated against it).
 */
export async function setUserPassword(
  tx: BusinessTx,
  userId: string,
  passwordHash: string,
  changedAt: Date,
  actorId: string = userId,
): Promise<void> {
  await tx
    .update(users)
    .set({
      rowversion: sql`${users.rowversion} + 1`,
      passwordHash,
      lastPasswordChangeAt: changedAt,
      failedLoginAttempts: 0,
      lockedUntil: null,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

export async function setUserStatus(
  tx: BusinessTx,
  userId: string,
  status: UserStatus,
  actorId: string = userId,
): Promise<void> {
  await tx
    .update(users)
    .set({
      rowversion: sql`${users.rowversion} + 1`,
      status,
      // Pre-PR-C invite completion activates a row that was legally born
      // with `platform_user_id NULL`. The transitional Account placeholder
      // is the principal id itself; real Account binding replaces it in
      // PR-C. Non-human principals explicitly keep NULL (users_nonhuman_account_check).
      ...(status === "active"
        ? {
            platformUserId: sql`CASE
              WHEN ${users.userType} IN ('user', 'support')
               AND ${users.platformUserId} IS NULL
              THEN ${users.id}
              ELSE ${users.platformUserId}
            END`,
          }
        : {}),
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

export async function setUserEmailVerified(
  tx: BusinessTx,
  userId: string,
  at: Date,
  actorId: string = userId,
): Promise<void> {
  await tx
    .update(users)
    .set({
      rowversion: sql`${users.rowversion} + 1`,
      emailVerifiedAt: at,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

export async function setUserMfa(
  tx: BusinessTx,
  userId: string,
  patch: { mfaEnabled: boolean; totpSecret: string | null },
  actorId: string = userId,
): Promise<void> {
  await tx
    .update(users)
    .set({
      ...patch,
      rowversion: sql`${users.rowversion} + 1`,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

/**
 * `mfa_enabled` flip ONLY — never writes the ciphertext, so a confirm
 * commit can never clobber a concurrent re-enrollment (or the lazy
 * migration's compare-and-set) with a stale secret value.
 */
export async function setUserMfaEnabled(
  tx: BusinessTx,
  userId: string,
  mfaEnabled: boolean,
  actorId: string = userId,
): Promise<void> {
  await tx
    .update(users)
    .set({
      rowversion: sql`${users.rowversion} + 1`,
      mfaEnabled,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

/**
 * Compare-and-set for the lazy v1→dek1 ciphertext migration (P2-T4):
 * updates ONLY `totpSecret` — never `mfaEnabled` — and ONLY while the
 * stored value still equals what the caller decrypted. Returns whether
 * the swap landed; `false` means a concurrent enrollment/confirm rewrote
 * the row and the migration must defer rather than overwrite it.
 */
export async function setUserTotpSecretIfMatch(
  tx: BusinessTx,
  userId: string,
  expected: string,
  next: string,
  actorId: string = userId,
): Promise<boolean> {
  const rows = await tx
    .update(users)
    .set({
      rowversion: sql`${users.rowversion} + 1`,
      totpSecret: next,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, userId), eq(users.totpSecret, expected)))
    .returning({ id: users.id });
  return rows.length > 0;
}

// ── PasswordPolicy ────────────────────────────────────────────────────

export type PasswordPolicyRow = typeof passwordPolicies.$inferSelect;

/** The tenant-level policy row (UNIQUE (tenant_id) — §3 singleton). */
export async function getPasswordPolicy(
  tx: BusinessTx,
): Promise<PasswordPolicyRow | undefined> {
  const rows = await tx.select().from(passwordPolicies).limit(1);
  return rows[0];
}

export type InsertPasswordPolicyInput = Omit<
  typeof passwordPolicies.$inferInsert,
  "tenantId"
>;

export async function insertPasswordPolicy(
  tx: BusinessTx,
  tenantId: string,
  input: InsertPasswordPolicyInput,
): Promise<PasswordPolicyRow> {
  const rows = await tx
    .insert(passwordPolicies)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("password_policies insert returned no row");
  return row;
}

/**
 * Idempotent policy write — `ON CONFLICT DO NOTHING` on the
 * `UNIQUE (tenant_id)` singleton so a seed re-run never duplicates the
 * tenant's policy row.
 */
export async function ensurePasswordPolicy(
  tx: BusinessTx,
  tenantId: string,
  input: InsertPasswordPolicyInput,
): Promise<void> {
  await tx
    .insert(passwordPolicies)
    .values({ tenantId, ...input })
    .onConflictDoNothing({ target: passwordPolicies.tenantId });
}

// ── TenantSetting (spec 03 §8) ────────────────────────────────────────

export type TenantSettingRow = typeof tenantSettings.$inferSelect;

/** One setting row by key — RLS scopes it to the context tenant. */
export async function getTenantSetting(
  tx: BusinessTx,
  key: string,
): Promise<TenantSettingRow | undefined> {
  const rows = await tx
    .select()
    .from(tenantSettings)
    .where(eq(tenantSettings.key, key))
    .limit(1);
  return rows[0];
}

/**
 * Idempotent setting write — `ON CONFLICT (tenant_id, key) DO UPDATE`
 * so the entitlement-snapshot refresh path rewrites in place instead of
 * delete+insert (and a re-resolve can never duplicate the row).
 */
export async function upsertTenantSetting(
  tx: BusinessTx,
  tenantId: string,
  key: string,
  value: unknown,
  actorId?: string | null,
): Promise<void> {
  await tx
    .insert(tenantSettings)
    .values({
      tenantId,
      key,
      value,
      ...(actorId === undefined ? {} : { createdBy: actorId }),
    })
    .onConflictDoUpdate({
      target: [tenantSettings.tenantId, tenantSettings.key],
      set: {
        value,
        rowversion: sql`${tenantSettings.rowversion} + 1`,
        ...(actorId === undefined ? {} : { updatedBy: actorId }),
        updatedAt: new Date(),
      },
    });
}

/**
 * Seed-default variant — `ON CONFLICT (tenant_id, key) DO NOTHING`: the
 * provisioning seed writes the DEFAULT only where the key is absent. A
 * `seed refresh` must never clobber a value the tenant already set
 * (leave.md §4.1's `leave.yearStart` is the first consumer — the tenant
 * owns the row once it exists).
 */
export async function ensureTenantSetting(
  tx: BusinessTx,
  tenantId: string,
  key: string,
  value: unknown,
  actorId?: string | null,
): Promise<void> {
  await tx
    .insert(tenantSettings)
    .values({
      tenantId,
      key,
      value,
      ...(actorId === undefined ? {} : { createdBy: actorId }),
    })
    .onConflictDoNothing({
      target: [tenantSettings.tenantId, tenantSettings.key],
    });
}

/** Purge the context tenant's settings — fixture/retention cleanup. */
export async function deleteTenantSettings(tx: BusinessTx): Promise<void> {
  await tx.delete(tenantSettings);
}

// ── PasswordHistory ───────────────────────────────────────────────────

export async function insertPasswordHistory(
  tx: BusinessTx,
  tenantId: string,
  userId: string,
  passwordHash: string,
): Promise<void> {
  await tx
    .insert(passwordHistory)
    .values({ tenantId, userId, passwordHash, createdBy: userId });
}

/** Newest-first hashes for the reuse check (policy `historyCount`). */
export async function listPasswordHistoryHashes(
  tx: BusinessTx,
  userId: string,
  limit: number,
): Promise<string[]> {
  const rows = await tx
    .select({ passwordHash: passwordHistory.passwordHash })
    .from(passwordHistory)
    .where(eq(passwordHistory.userId, userId))
    .orderBy(desc(passwordHistory.createdAt), desc(passwordHistory.id))
    .limit(limit);
  return rows.map((r) => r.passwordHash);
}

// ── Sessions ──────────────────────────────────────────────────────────

export type SessionRow = typeof sessions.$inferSelect;

export interface InsertSessionInput {
  id: string;
  userId: string;
  refreshTokenHash: string;
  deviceInfo?: string;
  userAgent?: string;
  ip?: string;
  lastUsedAt: Date;
  expiresAt: Date;
  /** Normally derived from the session owner; explicit only for tests. */
  createdBy?: string | null | undefined;
}

export async function insertSession(
  tx: BusinessTx,
  tenantId: string,
  input: InsertSessionInput,
): Promise<SessionRow> {
  const rows = await tx
    .insert(sessions)
    .values({
      tenantId,
      id: input.id,
      userId: input.userId,
      refreshTokenHash: input.refreshTokenHash,
      ...(input.deviceInfo === undefined
        ? {}
        : { deviceInfo: input.deviceInfo }),
      ...(input.userAgent === undefined ? {} : { userAgent: input.userAgent }),
      ...(input.ip === undefined ? {} : { ip: input.ip }),
      lastUsedAt: input.lastUsedAt,
      expiresAt: input.expiresAt,
      createdBy: input.createdBy ?? input.userId,
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("sessions insert returned no row");
  return row;
}

export async function findSessionById(
  tx: BusinessTx,
  sessionId: string,
): Promise<SessionRow | undefined> {
  const rows = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return rows[0];
}

/**
 * `SELECT … FOR UPDATE` — the rotation path locks the row so a concurrent
 * refresh serializes: the loser reads the POST-rotation hash and the
 * mismatch lands as reuse-detection, never a silent double-grant.
 */
export async function lockSessionById(
  tx: BusinessTx,
  sessionId: string,
): Promise<SessionRow | undefined> {
  const rows = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .for("update")
    .limit(1);
  return rows[0];
}

export async function rotateSessionToken(
  tx: BusinessTx,
  sessionId: string,
  patch: { refreshTokenHash: string; lastUsedAt: Date },
  actorId: string,
): Promise<void> {
  await tx
    .update(sessions)
    .set({
      ...patch,
      rowversion: sql`${sessions.rowversion} + 1`,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(sessions.id, sessionId));
}

/**
 * Revocation sets `revokedAt` + `revokedReason` (`03` §3 —
 * 'user-signout' | 'admin-revoke' | 'reuse-detected' | 'expired').
 */
export async function revokeSession(
  tx: BusinessTx,
  sessionId: string,
  reason: string,
  at: Date,
  actorId: string,
): Promise<void> {
  await tx
    .update(sessions)
    .set({
      rowversion: sql`${sessions.rowversion} + 1`,
      revokedAt: at,
      revokedReason: reason,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(sessions.id, sessionId));
}

/** Bulk revoke — password change/reset and reuse-family semantics. */
export async function revokeSessionsForUser(
  tx: BusinessTx,
  userId: string,
  reason: string,
  at: Date,
  options?: { exceptSessionId?: string; actorId?: string },
): Promise<void> {
  const conditions = [eq(sessions.userId, userId), isNull(sessions.revokedAt)];
  if (options?.exceptSessionId !== undefined) {
    conditions.push(ne(sessions.id, options.exceptSessionId));
  }
  await tx
    .update(sessions)
    .set({
      rowversion: sql`${sessions.rowversion} + 1`,
      revokedAt: at,
      revokedReason: reason,
      updatedBy: options?.actorId ?? userId,
      updatedAt: new Date(),
    })
    .where(and(...conditions));
}

// ── UserTokens ────────────────────────────────────────────────────────

export type UserTokenRow = typeof userTokens.$inferSelect;

export interface InsertUserTokenInput {
  userId?: string;
  email?: string;
  type: string;
  tokenHash: string;
  expiresAt: Date;
  invitedBy?: string;
  createdBy?: string | null;
  employeeId?: string; // §7.4 sendInvite — the token is targeted at the
  // employee it will bind (user_tokens.employee_id forward-ref).
}

export async function insertUserToken(
  tx: BusinessTx,
  tenantId: string,
  input: InsertUserTokenInput,
): Promise<UserTokenRow> {
  const rows = await tx
    .insert(userTokens)
    .values({
      tenantId,
      ...(input.userId === undefined ? {} : { userId: input.userId }),
      ...(input.email === undefined ? {} : { email: input.email }),
      type: input.type,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      ...(input.invitedBy === undefined ? {} : { invitedBy: input.invitedBy }),
      ...(input.employeeId === undefined
        ? {}
        : { employeeId: input.employeeId }),
      ...(input.createdBy === undefined
        ? input.invitedBy === undefined
          ? {}
          : { createdBy: input.invitedBy }
        : { createdBy: input.createdBy }),
      status: "pending",
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("user_tokens insert returned no row");
  return row;
}

export async function findUserTokenByHash(
  tx: BusinessTx,
  tokenHash: string,
): Promise<UserTokenRow | undefined> {
  const rows = await tx
    .select()
    .from(userTokens)
    .where(eq(userTokens.tokenHash, tokenHash))
    .limit(1);
  return rows[0];
}

/** A user's token rows (admin view / assertions) — newest first. */
export async function listUserTokensForUser(
  tx: BusinessTx,
  userId: string,
  type?: string,
): Promise<UserTokenRow[]> {
  const conditions = [eq(userTokens.userId, userId)];
  if (type !== undefined) conditions.push(eq(userTokens.type, type));
  return tx
    .select()
    .from(userTokens)
    .where(and(...conditions))
    .orderBy(desc(userTokens.createdAt), desc(userTokens.id));
}

/** pending | used | revoked | expired — the §3 single-use transitions. */
export async function markUserToken(
  tx: BusinessTx,
  tokenId: string,
  patch: {
    status: string;
    usedAt?: Date;
    acceptedAt?: Date;
  },
  actorId: string,
): Promise<void> {
  await tx
    .update(userTokens)
    .set({
      ...patch,
      rowversion: sql`${userTokens.rowversion} + 1`,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(userTokens.id, tokenId));
}

/** Re-issue semantics: older pending tokens of the same type die first. */
export async function revokePendingUserTokens(
  tx: BusinessTx,
  userId: string,
  type: string,
  at: Date,
  actorId: string,
): Promise<void> {
  await tx
    .update(userTokens)
    .set({
      rowversion: sql`${userTokens.rowversion} + 1`,
      status: "revoked",
      usedAt: at,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(userTokens.userId, userId),
        eq(userTokens.type, type),
        eq(userTokens.status, "pending"),
      ),
    );
}

// ── AuthenticationEvent ───────────────────────────────────────────────

export interface InsertAuthEventInput {
  userId?: string;
  eventType: string;
  success: boolean;
  failureReason?: string;
  ip?: string;
  userAgent?: string;
  /** Normally derived from the resolved principal when one is known. */
  createdBy?: string | null | undefined;
}

/** Login telemetry (`03` §3) — userId nullable: failures may not resolve. */
export async function insertAuthenticationEvent(
  tx: BusinessTx,
  tenantId: string,
  input: InsertAuthEventInput,
): Promise<void> {
  await tx.insert(authenticationEvents).values({
    tenantId,
    ...(input.userId === undefined ? {} : { userId: input.userId }),
    eventType: input.eventType,
    success: input.success,
    ...(input.failureReason === undefined
      ? {}
      : { failureReason: input.failureReason }),
    ...(input.ip === undefined ? {} : { ip: input.ip }),
    ...(input.userAgent === undefined ? {} : { userAgent: input.userAgent }),
    // Login telemetry is written by the auth path on the resolved
    // principal's behalf; unresolved attempts stay NULL in PR-B.
    ...(input.createdBy !== undefined
      ? { createdBy: input.createdBy }
      : input.userId === undefined
        ? {}
        : { createdBy: input.userId }),
  });
}

export type AuthenticationEventRow = typeof authenticationEvents.$inferSelect;

export async function listAuthenticationEvents(
  tx: BusinessTx,
  filter?: { userId?: string; eventType?: string },
): Promise<AuthenticationEventRow[]> {
  const conditions = [];
  if (filter?.userId !== undefined) {
    conditions.push(eq(authenticationEvents.userId, filter.userId));
  }
  if (filter?.eventType !== undefined) {
    conditions.push(eq(authenticationEvents.eventType, filter.eventType));
  }
  return tx
    .select()
    .from(authenticationEvents)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(authenticationEvents.createdAt, authenticationEvents.id);
}

// ── RBAC — Role / Permission / RolePermission / UserRole ──────────────

export type RoleRow = typeof roles.$inferSelect;
export type PermissionRow = typeof permissions.$inferSelect;
export type UserRoleRow = typeof userRoles.$inferSelect;

/**
 * The user's effective `resource:action` key set via
 * user_roles → role_permissions → permissions — the FLAT union the
 * guard's metadata check consumes. Row-scope is a separate axis: the
 * grant-level scope bindings (`scopeDepartmentId`/`scopeLocationId`/
 * `scopeManagerId`) ride `listScopedUserGrants` below and bound the
 * employee-row set each key reaches (P2-T8 — `03` §3 scope columns +
 * employee-core §8.2's `team:read` intersection rule).
 */
export async function listPermissionKeysForUser(
  tx: BusinessTx,
  userId: string,
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ key: permissions.key })
    .from(userRoles)
    .innerJoin(
      rolePermissions,
      and(
        eq(rolePermissions.tenantId, userRoles.tenantId),
        eq(rolePermissions.roleId, userRoles.roleId),
      ),
    )
    .innerJoin(
      permissions,
      and(
        eq(permissions.tenantId, rolePermissions.tenantId),
        eq(permissions.id, rolePermissions.permissionId),
      ),
    )
    .where(eq(userRoles.userId, userId));
  return rows.map((r) => r.key);
}

/**
 * The user's role KEY set via user_roles → roles — carried on the
 * principal alongside `permissions` so gates that bind a ROLE (not a
 * resolved key) can evaluate: `03` §10's unpurge + purged-view gates
 * are `system-administrator`-role checks, not permission checks.
 */
export async function listRoleKeysForUser(
  tx: BusinessTx,
  userId: string,
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ key: roles.key })
    .from(userRoles)
    .innerJoin(
      roles,
      and(
        eq(roles.tenantId, userRoles.tenantId),
        eq(roles.id, userRoles.roleId),
      ),
    )
    .where(eq(userRoles.userId, userId));
  return rows.map((r) => r.key);
}

/**
 * One row per (user_roles binding × permission key the role grants) —
 * the principal's scope descriptor input (P2-T8, `03` §3): each
 * binding carries its role's key + permission keys + the `scope_*`
 * bounds, folded per binding in the caller into `ScopedGrant`s. A
 * binding on a role with zero permissions still returns a row
 * (`permissionKey` null) — the grant itself is what scopes.
 */
export async function listScopedUserGrants(
  tx: BusinessTx,
  userId: string,
): Promise<
  {
    userRoleId: string;
    roleKey: string;
    permissionKey: string | null;
    scopeType: UserRoleScopeType;
    scopeDepartmentId: string | null;
    scopeLocationId: string | null;
    scopeManagerId: string | null;
    scopeGroupId: string | null;
  }[]
> {
  return tx
    .select({
      userRoleId: userRoles.id,
      roleKey: roles.key,
      permissionKey: permissions.key,
      scopeType: userRoles.scopeType,
      scopeDepartmentId: userRoles.scopeDepartmentId,
      scopeLocationId: userRoles.scopeLocationId,
      scopeManagerId: userRoles.scopeManagerId,
      scopeGroupId: userRoles.scopeGroupId,
    })
    .from(userRoles)
    .innerJoin(
      roles,
      and(
        eq(roles.tenantId, userRoles.tenantId),
        eq(roles.id, userRoles.roleId),
      ),
    )
    .leftJoin(
      rolePermissions,
      and(
        eq(rolePermissions.tenantId, userRoles.tenantId),
        eq(rolePermissions.roleId, userRoles.roleId),
      ),
    )
    .leftJoin(
      permissions,
      and(
        eq(permissions.tenantId, rolePermissions.tenantId),
        eq(permissions.id, rolePermissions.permissionId),
      ),
    )
    .where(eq(userRoles.userId, userId));
}

/**
 * user_roles scope bindings — a retired dept/location must not leave a
 * role scope pointing at it (`03` §3 scope columns are value refs).
 * Lives with the identity queries: `user_roles` is an identity table —
 * the org lifecycle gate consumes the count but does not own the read.
 */
export async function countUserRolesScopedToDepartment(
  tx: BusinessTx,
  departmentId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(userRoles)
    .where(eq(userRoles.scopeDepartmentId, departmentId));
  return rows[0]?.n ?? 0;
}

export async function countUserRolesScopedToLocation(
  tx: BusinessTx,
  locationId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(userRoles)
    .where(eq(userRoles.scopeLocationId, locationId));
  return rows[0]?.n ?? 0;
}

export async function findRoleByKey(
  tx: BusinessTx,
  key: string,
): Promise<RoleRow | undefined> {
  const rows = await tx.select().from(roles).where(eq(roles.key, key)).limit(1);
  return rows[0];
}

export async function insertRole(
  tx: BusinessTx,
  tenantId: string,
  input: {
    key: string;
    name: string;
    isSystem?: boolean;
    createdBy?: string | null;
  },
): Promise<RoleRow> {
  const rows = await tx
    .insert(roles)
    .values({
      tenantId,
      key: input.key,
      name: input.name,
      isSystem: input.isSystem ?? false,
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("roles insert returned no row");
  return row;
}

export async function listPermissionKeys(tx: BusinessTx): Promise<string[]> {
  const rows = await tx.select({ key: permissions.key }).from(permissions);
  return rows.map((row) => row.key);
}

export async function findPermissionByKey(
  tx: BusinessTx,
  key: string,
): Promise<PermissionRow | undefined> {
  const rows = await tx
    .select()
    .from(permissions)
    .where(eq(permissions.key, key))
    .limit(1);
  return rows[0];
}

export async function insertPermission(
  tx: BusinessTx,
  tenantId: string,
  input: { key: string; description?: string; createdBy?: string | null },
): Promise<PermissionRow> {
  const rows = await tx
    .insert(permissions)
    .values({
      tenantId,
      key: input.key,
      ...(input.description === undefined
        ? {}
        : { description: input.description }),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("permissions insert returned no row");
  return row;
}

export async function insertRolePermission(
  tx: BusinessTx,
  tenantId: string,
  input: { roleId: string; permissionId: string; createdBy?: string | null },
): Promise<void> {
  await tx.insert(rolePermissions).values({
    tenantId,
    roleId: input.roleId,
    permissionId: input.permissionId,
    ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
  });
}

/**
 * Idempotent grant — the seed step's re-run path. `ON CONFLICT DO
 * NOTHING` on the (tenant, role, permission) unique makes a second seed
 * pass a no-op instead of a unique-violation abort.
 */
export async function ensureRolePermission(
  tx: BusinessTx,
  tenantId: string,
  input: { roleId: string; permissionId: string; createdBy?: string | null },
): Promise<void> {
  await tx
    .insert(rolePermissions)
    .values({
      tenantId,
      roleId: input.roleId,
      permissionId: input.permissionId,
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .onConflictDoNothing({
      target: [
        rolePermissions.tenantId,
        rolePermissions.roleId,
        rolePermissions.permissionId,
      ],
    });
}

/**
 * The holder of a role key (used by the provisioner to find the seeded
 * admin — the role binding, not the caller's current input, identifies
 * who the admin is).
 */
export async function findUserByRoleKey(
  tx: BusinessTx,
  roleKey: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .select({ user: users })
    .from(userRoles)
    .innerJoin(
      roles,
      and(
        eq(roles.tenantId, userRoles.tenantId),
        eq(roles.id, userRoles.roleId),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.tenantId, userRoles.tenantId),
        eq(users.id, userRoles.userId),
      ),
    )
    .where(eq(roles.key, roleKey))
    .limit(1);
  return rows[0]?.user;
}

/** Cascades role_permissions + user_roles (FKs are ON DELETE CASCADE). */
export async function deleteRole(
  tx: BusinessTx,
  roleId: string,
): Promise<void> {
  await tx.delete(roles).where(eq(roles.id, roleId));
}

/** Cascades role_permissions (FK is ON DELETE CASCADE). */
export async function deletePermission(
  tx: BusinessTx,
  permissionId: string,
): Promise<void> {
  await tx.delete(permissions).where(eq(permissions.id, permissionId));
}

/** The tenant's policy row — RLS scopes the delete to the context tenant. */
export async function deletePasswordPolicy(tx: BusinessTx): Promise<void> {
  await tx.delete(passwordPolicies);
}

/** Purge the context tenant's telemetry — fixture/retention cleanup. */
export async function deleteAuthenticationEvents(
  tx: BusinessTx,
): Promise<void> {
  await tx.delete(authenticationEvents);
}

export type UserRoleScopeType = "all" | "self" | "scoped";

export interface InsertUserRoleInput {
  userId: string;
  roleId: string;
  /**
   * Explicit scope mode (adr/0009): `all` is unbounded within the role's
   * keys, `self` is the linked employee only, and `scoped` consumes the
   * `scope_*` bounds. Defaults to `all` only because legacy/simple
   * call sites carry no mode; callers binding any scope column must pass
   * `scoped` explicitly — the database CHECK rejects inference.
   */
  scopeType?: UserRoleScopeType;
  scopeDepartmentId?: string;
  scopeLocationId?: string;
  scopeManagerId?: string;
  /** The named scope collection (`03` §3, scope-groups): bounds the
   *  grant to the group's live member bounds — maintained centrally,
   *  never repeated per user. */
  scopeGroupId?: string;
  createdBy?: string | null;
}

/**
 * Idempotent role binding — same re-run rationale as ensureRolePermission
 * (the unique spans the scope columns with NULLS NOT DISTINCT).
 */
export async function ensureUserRole(
  tx: BusinessTx,
  tenantId: string,
  input: InsertUserRoleInput,
): Promise<boolean> {
  const rows = await tx
    .insert(userRoles)
    .values({
      tenantId,
      userId: input.userId,
      roleId: input.roleId,
      scopeType: input.scopeType ?? "all",
      ...(input.scopeDepartmentId === undefined
        ? {}
        : { scopeDepartmentId: input.scopeDepartmentId }),
      ...(input.scopeLocationId === undefined
        ? {}
        : { scopeLocationId: input.scopeLocationId }),
      ...(input.scopeManagerId === undefined
        ? {}
        : { scopeManagerId: input.scopeManagerId }),
      ...(input.scopeGroupId === undefined
        ? {}
        : { scopeGroupId: input.scopeGroupId }),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .onConflictDoNothing({
      target: [
        userRoles.tenantId,
        userRoles.userId,
        userRoles.roleId,
        userRoles.scopeType,
        userRoles.scopeDepartmentId,
        userRoles.scopeLocationId,
        userRoles.scopeManagerId,
        userRoles.scopeGroupId,
      ],
    })
    .returning({ id: userRoles.id });
  // true when the binding was actually written — callers audit NEW
  // grants only (a privilege change must never be a silent no-op).
  return rows.length > 0;
}

export async function insertUserRole(
  tx: BusinessTx,
  tenantId: string,
  input: InsertUserRoleInput,
): Promise<UserRoleRow> {
  const rows = await tx
    .insert(userRoles)
    .values({
      tenantId,
      userId: input.userId,
      roleId: input.roleId,
      scopeType: input.scopeType ?? "all",
      ...(input.scopeDepartmentId === undefined
        ? {}
        : { scopeDepartmentId: input.scopeDepartmentId }),
      ...(input.scopeLocationId === undefined
        ? {}
        : { scopeLocationId: input.scopeLocationId }),
      ...(input.scopeManagerId === undefined
        ? {}
        : { scopeManagerId: input.scopeManagerId }),
      ...(input.scopeGroupId === undefined
        ? {}
        : { scopeGroupId: input.scopeGroupId }),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("user_roles insert returned no row");
  return row;
}

// ── MfaRecoveryCode ───────────────────────────────────────────────────

export type MfaRecoveryCodeRow = typeof mfaRecoveryCodes.$inferSelect;

export async function insertMfaRecoveryCodes(
  tx: BusinessTx,
  tenantId: string,
  userId: string,
  codeHashes: string[],
): Promise<void> {
  if (codeHashes.length === 0) return;
  await tx.insert(mfaRecoveryCodes).values(
    codeHashes.map((codeHash) => ({
      tenantId,
      userId,
      codeHash,
      createdBy: userId,
    })),
  );
}

/** Unused codes for the consume check — newest-first. */
export async function listUnusedRecoveryCodes(
  tx: BusinessTx,
  userId: string,
): Promise<MfaRecoveryCodeRow[]> {
  return tx
    .select()
    .from(mfaRecoveryCodes)
    .where(
      and(eq(mfaRecoveryCodes.userId, userId), isNull(mfaRecoveryCodes.usedAt)),
    )
    .orderBy(mfaRecoveryCodes.createdAt, mfaRecoveryCodes.id);
}

export async function markRecoveryCodeUsed(
  tx: BusinessTx,
  codeId: string,
  at: Date,
  actorId: string,
): Promise<void> {
  await tx
    .update(mfaRecoveryCodes)
    .set({
      rowversion: sql`${mfaRecoveryCodes.rowversion} + 1`,
      usedAt: at,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(mfaRecoveryCodes.id, codeId));
}

/** Re-enrollment replaces the whole code set (old codes die). */
export async function deleteRecoveryCodesForUser(
  tx: BusinessTx,
  userId: string,
): Promise<void> {
  await tx.delete(mfaRecoveryCodes).where(eq(mfaRecoveryCodes.userId, userId));
}

// ── Audit chain (P1-T7) ─────────────────────────────────────────────────
// The hash-chained append primitives. The AuditWriter composes these
// inside the caller's withTenant() transaction: lock the chain head,
// read it, append the linked row — all before the state change commits.
// spec 03 §8; the canonical-hash contract lives in shared/audit.

export type AuditLogRow = typeof auditLogs.$inferSelect;

/**
 * The chain-head mutex: `pg_advisory_xact_lock`, NOT `pg_advisory_lock`
 * — xact-scoped releases at commit/rollback; a session-scoped advisory
 * lock would leak into the shared `app_runtime` pool (the same reason
 * `withTenant()` sets `app.current_tenant_id` transaction-locally —
 * the T5 provisioning lock documents the pool-leak lesson). Keyed by
 * chain scope: one lock per tenant chain (the chain's prev_hash links
 * are per-tenant, so two tenants appending never contend).
 *
 * `BusinessTx`-only by signature: outside a transaction the lock
 * acquires and releases in the same instant — a silent no-op the type
 * system should not permit.
 */
export async function acquireAuditChainLock(
  tx: BusinessTx,
  tenantId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${"myofficehrm-audit-business:" + tenantId}, 0))`,
  );
}

/** The current chain head (RLS scopes the read to the tx's tenant). */
export async function selectAuditChainHead(
  tx: BusinessTx,
): Promise<{ seq: number; hash: string } | undefined> {
  const rows = await tx
    .select({ seq: auditLogs.seq, hash: auditLogs.hash })
    .from(auditLogs)
    .orderBy(desc(auditLogs.seq))
    .limit(1);
  return rows[0];
}

/**
 * The canonical inet text for hashing. `host($1::inet)` runs the
 * input through Postgres's own canonicalization (lowercase, compressed
 * IPv6, mask stripped) so the hashed bytes match exactly what a
 * verifier reads back from the stored `inet` column. An unparseable
 * input raises — a failed audit append fails the transaction, which is
 * the posture the chain exists for (never a silent skip).
 *
 * This fail-closed posture makes correct `TRUST_PROXY` configuration
 * load-bearing: a misconfigured proxy yields garbage X-Forwarded-For →
 * unparseable `request.ip` → FAILED WRITES, not silent skips. If you
 * are debugging a failed request that traces here, check the proxy
 * chain before weakening this — the strictness is deliberate.
 */
export async function canonicalInet(
  tx: BusinessTx,
  ip: string,
): Promise<string> {
  const rows = await tx.execute<{ ip: string }>(
    sql`SELECT host(${ip}::inet) AS ip`,
  );
  return rows.rows[0]!.ip;
}

export type BusinessAuditActorType =
  "user" | "api_user" | "system_job" | "support";

export interface InsertAuditLogInput {
  /** Writer-supplied — the hash binds it, so it must NOT default. */
  id: string;
  seq: number;
  actorId: string | null;
  actorType: BusinessAuditActorType;
  action: string;
  entityType: string | null;
  entityId: string | null;
  timestamp: Date;
  changedFields: unknown;
  previousValues: unknown;
  newValues: unknown;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  prevHash: string | null;
  hash: string;
  /** The append itself is system/user authored — normally the actor id. */
  createdBy?: string | null;
}

export async function insertAuditLog(
  tx: BusinessTx,
  tenantId: string,
  input: InsertAuditLogInput,
): Promise<AuditLogRow> {
  const rows = await tx
    .insert(auditLogs)
    .values({
      tenantId,
      id: input.id,
      seq: input.seq,
      actorId: input.actorId,
      actorType: input.actorType,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      timestamp: input.timestamp,
      changedFields: input.changedFields,
      previousValues: input.previousValues,
      newValues: input.newValues,
      requestId: input.requestId,
      ip: input.ip,
      userAgent: input.userAgent,
      prevHash: input.prevHash,
      hash: input.hash,
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  return rows[0]!;
}

/** Every chain row for the tx's tenant, oldest first (verifier order). */
export async function listAuditLogs(tx: BusinessTx): Promise<AuditLogRow[]> {
  return tx.select().from(auditLogs).orderBy(auditLogs.seq);
}

/**
 * Fixture seams (integration specs only — mirrors the catalog package's
 * deleteTenantsBySlug/backdateProvisioningJob convention). Product code
 * never calls these: they exist so specs can ATTEMPT the mutations the
 * append-only grant posture forbids — as app_runtime both throw
 * insufficient-privilege (42501), which IS the assertion.
 */
export async function attemptAuditRowUpdate(
  tx: BusinessTx,
  id: string,
  newValues: unknown,
): Promise<void> {
  await tx
    .update(auditLogs)
    .set({
      rowversion: sql`${auditLogs.rowversion} + 1`,
      newValues,
    })
    .where(eq(auditLogs.id, id));
}

export async function attemptAuditRowDelete(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(auditLogs).where(eq(auditLogs.id, id));
}
