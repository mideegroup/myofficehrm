import {
  and,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  ne,
  sql,
} from "drizzle-orm";

import type { PlatformDb, PlatformTx } from "./executor.js";
import {
  accountAuthEvents,
  accountEmails,
  accountPasswordHistory,
  accountTokens,
  mfaRecoveryCodes,
  platformDeks,
  platformOperatorGrants,
  platformSessions,
  platformSettings,
  platformUsers,
  tenantMemberships,
  tenants,
} from "./schema.js";

/**
 * Account-domain catalog queries (spec 03 §2, adr/0008) — the global
 * Account, its emails/tokens/password history/recovery codes, platform
 * sessions, the tenant membership index, operator grants, login
 * telemetry, and the platform DEK store. `catalog/` composes these
 * through the platform executor (it cannot import `drizzle-orm`).
 *
 * Every function takes the executor handle or a transaction — the caller
 * chooses the atomic unit.
 */
type Db = PlatformDb | PlatformTx;

// ── Accounts (platform_users) ─────────────────────────────────────────

export type AccountRow = typeof platformUsers.$inferSelect;
export type AccountStatus = AccountRow["status"];
export type AccountEmailRow = typeof accountEmails.$inferSelect;

export async function findAccountById(
  db: Db,
  id: string,
): Promise<AccountRow | undefined> {
  const [row] = await db
    .select()
    .from(platformUsers)
    .where(eq(platformUsers.id, id))
    .limit(1);
  return row;
}

/** `SELECT … FOR UPDATE` — serializes credential/MFA writes per Account. */
export async function lockAccountById(
  tx: PlatformTx,
  id: string,
): Promise<AccountRow | undefined> {
  const [row] = await tx
    .select()
    .from(platformUsers)
    .where(eq(platformUsers.id, id))
    .for("update")
    .limit(1);
  return row;
}

/**
 * The Account behind a VERIFIED address. `kind: "primary"` is the
 * sign-in lookup (the sign-in identity is the verified primary email —
 * D20); omit it for password reset, which honors any verified address
 * (primary or recovery — adr/0008). Unverified addresses never resolve.
 */
export async function findAccountByVerifiedEmail(
  db: Db,
  normalizedEmail: string,
  opts: { kind?: "primary" | "recovery" } = {},
): Promise<{ account: AccountRow; email: AccountEmailRow } | undefined> {
  const [row] = await db
    .select({ account: platformUsers, email: accountEmails })
    .from(accountEmails)
    .innerJoin(
      platformUsers,
      eq(platformUsers.id, accountEmails.platformUserId),
    )
    .where(
      and(
        eq(accountEmails.normalizedEmail, normalizedEmail),
        isNotNull(accountEmails.verifiedAt),
        ...(opts.kind === undefined ? [] : [eq(accountEmails.kind, opts.kind)]),
      ),
    )
    .limit(1);
  return row;
}

/** Any address row (verified or not) — the global-uniqueness probe. */
export async function findAccountEmailByNormalized(
  db: Db,
  normalizedEmail: string,
): Promise<AccountEmailRow | undefined> {
  const [row] = await db
    .select()
    .from(accountEmails)
    .where(eq(accountEmails.normalizedEmail, normalizedEmail))
    .limit(1);
  return row;
}

export async function listAccountEmails(
  db: Db,
  platformUserId: string,
): Promise<AccountEmailRow[]> {
  return db
    .select()
    .from(accountEmails)
    .where(eq(accountEmails.platformUserId, platformUserId))
    .orderBy(accountEmails.kind);
}

export interface InsertAccountInput {
  id?: string;
  displayName: string;
  passwordHash: string | null;
  passwordProfileLength?: number | null;
  passwordProfileClasses?: number | null;
  status: AccountStatus;
  lastPasswordChangeAt?: Date | null;
}

export async function insertAccount(
  db: Db,
  input: InsertAccountInput,
): Promise<AccountRow> {
  const [row] = await db
    .insert(platformUsers)
    .values({
      ...(input.id === undefined ? {} : { id: input.id }),
      displayName: input.displayName,
      passwordHash: input.passwordHash,
      passwordProfileLength: input.passwordProfileLength ?? null,
      passwordProfileClasses: input.passwordProfileClasses ?? null,
      status: input.status,
      lastPasswordChangeAt: input.lastPasswordChangeAt ?? null,
    })
    .returning();
  if (row === undefined)
    throw new Error("platform_users insert returned no row");
  return row;
}

export async function insertAccountEmail(
  db: Db,
  input: {
    platformUserId: string;
    email: string;
    normalizedEmail: string;
    kind: "primary" | "recovery";
    verifiedAt: Date | null;
  },
): Promise<AccountEmailRow> {
  const [row] = await db.insert(accountEmails).values(input).returning();
  if (row === undefined)
    throw new Error("account_emails insert returned no row");
  return row;
}

export async function markAccountEmailVerified(
  db: Db,
  id: string,
  at: Date,
): Promise<void> {
  await db
    .update(accountEmails)
    .set({ verifiedAt: at, updatedAt: new Date() })
    .where(eq(accountEmails.id, id));
}

/** One address row of an Account by kind — primary/recovery lookup. */
export async function findAccountEmailByKind(
  db: Db,
  platformUserId: string,
  kind: "primary" | "recovery",
): Promise<AccountEmailRow | undefined> {
  const [row] = await db
    .select()
    .from(accountEmails)
    .where(
      and(
        eq(accountEmails.platformUserId, platformUserId),
        eq(accountEmails.kind, kind),
      ),
    )
    .limit(1);
  return row;
}

/**
 * Move an address row to a different address in place — the primary-email
 * change/revoke path preserves the row identity while the global
 * normalized-email unique index arbitrates cross-account races.
 */
export async function updateAccountEmailAddress(
  db: Db,
  id: string,
  input: { email: string; normalizedEmail: string; verifiedAt: Date },
): Promise<AccountEmailRow | undefined> {
  const rows = await db
    .update(accountEmails)
    .set({ ...input, updatedAt: new Date() })
    .where(eq(accountEmails.id, id))
    .returning();
  return rows[0];
}

/** Delete one address row — recovery replacement/removal. */
export async function deleteAccountEmail(db: Db, id: string): Promise<number> {
  const rows = await db
    .delete(accountEmails)
    .where(eq(accountEmails.id, id))
    .returning({ id: accountEmails.id });
  return rows.length;
}

export async function setAccountStatus(
  db: Db,
  id: string,
  status: AccountStatus,
): Promise<void> {
  await db
    .update(platformUsers)
    .set({ status, updatedAt: new Date() })
    .where(eq(platformUsers.id, id));
}

/**
 * Invite acceptance's activation compare-and-set. The status predicate is
 * part of the UPDATE so a concurrent erase/disable cannot be overwritten by
 * a stale read: Postgres re-evaluates it after the row lock is acquired.
 */
export async function activateInvitedAccount(
  db: Db,
  id: string,
): Promise<AccountRow | undefined> {
  const rows = await db
    .update(platformUsers)
    .set({ status: "active", updatedAt: new Date() })
    .where(and(eq(platformUsers.id, id), eq(platformUsers.status, "invited")))
    .returning();
  return rows[0];
}

/** Account-wide soft-lock bookkeeping + last-login stamp. */
export async function updateAccountLoginState(
  db: Db,
  id: string,
  patch: {
    failedLoginAttempts?: number;
    lockedUntil?: Date | null;
    lastLoginAt?: Date;
  },
): Promise<void> {
  await db
    .update(platformUsers)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(platformUsers.id, id));
}

/**
 * Explicitly pin the Account's default-tenant preference — an unconditional
 * replace among ACTIVE Accounts (the last explicit write wins). The lifecycle
 * predicate is part of the UPDATE, not a separate read: when this statement
 * queues behind Account erasure's row lock, READ COMMITTED re-evaluates it
 * against the post-erasure tombstone before writing. Returns whether the row
 * was written so the endpoint can fail rather than report a phantom success.
 * This is UX state only: every use is re-verified by the authoritative
 * tenant-entry flow.
 */
export async function setAccountDefaultTenant(
  db: Db,
  id: string,
  tenantId: string,
): Promise<boolean> {
  const rows = await db
    .update(platformUsers)
    .set({ defaultTenantId: tenantId, updatedAt: new Date() })
    .where(and(eq(platformUsers.id, id), eq(platformUsers.status, "active")))
    .returning({ id: platformUsers.id });
  return rows.length > 0;
}

/**
 * Race-safe first-membership initialization: one atomic UPDATE wins the
 * NULL slot; every concurrent or later initializer leaves the existing
 * preference untouched. The ACTIVE predicate serves the same erasure race
 * as the explicit write — a blocked initializer must not repopulate the
 * column on a tombstoned Account. Returns whether this call wrote the pin.
 */
export async function setAccountDefaultTenantIfNull(
  db: Db,
  id: string,
  tenantId: string,
): Promise<boolean> {
  const rows = await db
    .update(platformUsers)
    .set({ defaultTenantId: tenantId, updatedAt: new Date() })
    .where(
      and(
        eq(platformUsers.id, id),
        eq(platformUsers.status, "active"),
        isNull(platformUsers.defaultTenantId),
      ),
    )
    .returning({ id: platformUsers.id });
  return rows.length > 0;
}

/**
 * A credential set: the new hash + the non-secret profile + the change
 * stamp; the account-wide soft lock clears (a fresh credential is a
 * fresh start).
 */
export async function setAccountPassword(
  db: Db,
  id: string,
  input: {
    passwordHash: string;
    profileLength: number;
    profileClasses: number;
    changedAt: Date;
  },
): Promise<void> {
  await db
    .update(platformUsers)
    .set({
      passwordHash: input.passwordHash,
      passwordProfileLength: input.profileLength,
      passwordProfileClasses: input.profileClasses,
      lastPasswordChangeAt: input.changedAt,
      credentialsChangedAt: input.changedAt,
      failedLoginAttempts: 0,
      lockedUntil: null,
      updatedAt: new Date(),
    })
    .where(eq(platformUsers.id, id));
}

/** Bump the credential-state epoch without touching the password —
 *  the sign-in email change path: authentication-in-progress (the
 *  stateless MFA login challenge) was authorized under the retired
 *  credential state and must die with it. */
export async function markAccountCredentialsChanged(
  db: Db,
  id: string,
  at: Date,
): Promise<void> {
  await db
    .update(platformUsers)
    .set({ credentialsChangedAt: at, updatedAt: new Date() })
    .where(eq(platformUsers.id, id));
}

export async function setAccountMfa(
  db: Db,
  id: string,
  patch: { mfaEnabled: boolean; totpSecret: string | null },
): Promise<void> {
  await db
    .update(platformUsers)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(platformUsers.id, id));
}

/** `mfa_enabled` flip ONLY — a confirm never rewrites the ciphertext. */
export async function setAccountMfaEnabled(
  db: Db,
  id: string,
  mfaEnabled: boolean,
): Promise<void> {
  await db
    .update(platformUsers)
    .set({ mfaEnabled, updatedAt: new Date() })
    .where(eq(platformUsers.id, id));
}

// ── Password history (append-only) ────────────────────────────────────

export async function insertAccountPasswordHistory(
  db: Db,
  platformUserId: string,
  passwordHash: string,
): Promise<void> {
  await db
    .insert(accountPasswordHistory)
    .values({ platformUserId, passwordHash });
}

/** Newest-first hashes for the platform policy's reuse check. */
export async function listAccountPasswordHistory(
  db: Db,
  platformUserId: string,
  limit: number,
): Promise<string[]> {
  if (limit <= 0) return [];
  const rows = await db
    .select({ passwordHash: accountPasswordHistory.passwordHash })
    .from(accountPasswordHistory)
    .where(eq(accountPasswordHistory.platformUserId, platformUserId))
    .orderBy(
      desc(accountPasswordHistory.createdAt),
      desc(accountPasswordHistory.id),
    )
    .limit(limit);
  return rows.map((r) => r.passwordHash);
}

// ── Platform sessions ─────────────────────────────────────────────────

export type PlatformSessionRow = typeof platformSessions.$inferSelect;

export interface InsertPlatformSessionInput {
  id: string;
  platformUserId: string;
  refreshTokenHash: string;
  authMethod?: "password" | "sso";
  mfaVerifiedAt?: Date | null;
  deviceInfo?: string;
  userAgent?: string;
  ip?: string;
  lastUsedAt: Date;
  expiresAt: Date;
}

export async function insertPlatformSession(
  db: Db,
  input: InsertPlatformSessionInput,
): Promise<PlatformSessionRow> {
  const [row] = await db
    .insert(platformSessions)
    .values({
      id: input.id,
      platformUserId: input.platformUserId,
      refreshTokenHash: input.refreshTokenHash,
      authMethod: input.authMethod ?? "password",
      mfaVerifiedAt: input.mfaVerifiedAt ?? null,
      deviceInfo: input.deviceInfo ?? null,
      userAgent: input.userAgent ?? null,
      ip: input.ip ?? null,
      lastUsedAt: input.lastUsedAt,
      expiresAt: input.expiresAt,
    })
    .returning();
  if (row === undefined) {
    throw new Error("platform_sessions insert returned no row");
  }
  return row;
}

export async function findPlatformSessionById(
  db: Db,
  id: string,
): Promise<PlatformSessionRow | undefined> {
  const [row] = await db
    .select()
    .from(platformSessions)
    .where(eq(platformSessions.id, id))
    .limit(1);
  return row;
}

/** Rotation lock — concurrent refreshes serialize; the loser's rotated-out
 *  credential lands in the bounded `previousRefreshTokenHashes` evidence
 *  window used for reuse detection. */
export async function lockPlatformSessionById(
  tx: PlatformTx,
  id: string,
): Promise<PlatformSessionRow | undefined> {
  const [row] = await tx
    .select()
    .from(platformSessions)
    .where(eq(platformSessions.id, id))
    .for("update")
    .limit(1);
  return row;
}

export async function rotatePlatformSessionToken(
  db: Db,
  id: string,
  patch: {
    refreshTokenHash: string;
    previousRefreshTokenHashes: string[];
    lastUsedAt: Date;
  },
): Promise<void> {
  await db
    .update(platformSessions)
    .set(patch)
    .where(eq(platformSessions.id, id));
}

export async function markPlatformSessionMfaVerified(
  db: Db,
  id: string,
  at: Date,
): Promise<void> {
  await db
    .update(platformSessions)
    .set({ mfaVerifiedAt: at })
    .where(eq(platformSessions.id, id));
}

/** Revoke ONE session (no-op on an already-revoked row). */
export async function revokePlatformSession(
  db: Db,
  id: string,
  reason: string,
  at: Date,
): Promise<void> {
  await db
    .update(platformSessions)
    .set({ revokedAt: at, revokedReason: reason })
    .where(
      and(eq(platformSessions.id, id), isNull(platformSessions.revokedAt)),
    );
}

/**
 * Revoke every live session of an Account — password change/reset,
 * Account disable/erasure. Every tenant session dies with them through
 * the guard's psid check. Returns the revoked count.
 */
export async function revokePlatformSessionsForAccount(
  db: Db,
  platformUserId: string,
  reason: string,
  at: Date,
  opts: { exceptSessionId?: string } = {},
): Promise<number> {
  const rows = await db
    .update(platformSessions)
    .set({ revokedAt: at, revokedReason: reason })
    .where(
      and(
        eq(platformSessions.platformUserId, platformUserId),
        isNull(platformSessions.revokedAt),
        ...(opts.exceptSessionId === undefined
          ? []
          : [ne(platformSessions.id, opts.exceptSessionId)]),
      ),
    )
    .returning({ id: platformSessions.id });
  return rows.length;
}

/**
 * The PLATFORM_SESSION_DIRECTORY read: the session is live (not revoked,
 * not expired) AND its Account is `active`. One indexed PK read joined to
 * the Account row — the guard's second per-request read (adr/0008).
 */
export async function findLivePlatformSession(
  db: Db,
  id: string,
  now: Date,
): Promise<
  | {
      id: string;
      platformUserId: string;
      mfaVerifiedAt: Date | null;
      expiresAt: Date;
      mfaEnabled: boolean;
      passwordProfileLength: number | null;
      passwordProfileClasses: number | null;
      lastPasswordChangeAt: Date | null;
    }
  | undefined
> {
  const [row] = await db
    .select({
      id: platformSessions.id,
      platformUserId: platformSessions.platformUserId,
      mfaVerifiedAt: platformSessions.mfaVerifiedAt,
      expiresAt: platformSessions.expiresAt,
      mfaEnabled: platformUsers.mfaEnabled,
      passwordProfileLength: platformUsers.passwordProfileLength,
      passwordProfileClasses: platformUsers.passwordProfileClasses,
      lastPasswordChangeAt: platformUsers.lastPasswordChangeAt,
    })
    .from(platformSessions)
    .innerJoin(
      platformUsers,
      eq(platformUsers.id, platformSessions.platformUserId),
    )
    .where(
      and(
        eq(platformSessions.id, id),
        isNull(platformSessions.revokedAt),
        gt(platformSessions.expiresAt, now),
        eq(platformUsers.status, "active"),
      ),
    )
    .limit(1);
  return row;
}

// ── Account tokens (passwordReset | emailVerify | emailChange[Revoke]) ─

export type AccountTokenRow = typeof accountTokens.$inferSelect;
export type AccountTokenType = AccountTokenRow["type"];

export async function insertAccountToken(
  db: Db,
  input: {
    platformUserId: string;
    type: AccountTokenType;
    targetEmail: string | null;
    tokenHash: string;
    expiresAt: Date;
  },
): Promise<AccountTokenRow> {
  const [row] = await db
    .insert(accountTokens)
    .values({ ...input, status: "pending" })
    .returning();
  if (row === undefined)
    throw new Error("account_tokens insert returned no row");
  return row;
}

export async function lockAccountTokenByHash(
  tx: PlatformTx,
  tokenHash: string,
): Promise<AccountTokenRow | undefined> {
  const [row] = await tx
    .select()
    .from(accountTokens)
    .where(eq(accountTokens.tokenHash, tokenHash))
    .for("update")
    .limit(1);
  return row;
}

export async function findAccountTokenByHash(
  db: Db,
  tokenHash: string,
): Promise<AccountTokenRow | undefined> {
  const [row] = await db
    .select()
    .from(accountTokens)
    .where(eq(accountTokens.tokenHash, tokenHash))
    .limit(1);
  return row;
}

export async function listAccountTokens(
  db: Db,
  platformUserId: string,
  type?: AccountTokenType,
): Promise<AccountTokenRow[]> {
  return db
    .select()
    .from(accountTokens)
    .where(
      and(
        eq(accountTokens.platformUserId, platformUserId),
        ...(type === undefined ? [] : [eq(accountTokens.type, type)]),
      ),
    )
    .orderBy(desc(accountTokens.createdAt), desc(accountTokens.id));
}

/** pending → used | revoked | expired (single-use transitions). */
export async function markAccountToken(
  db: Db,
  id: string,
  patch: { status: "used" | "revoked" | "expired"; usedAt?: Date },
): Promise<void> {
  await db
    .update(accountTokens)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(accountTokens.id, id));
}

/** Re-issue semantics: older pending tokens of the type die first. */
export async function revokePendingAccountTokens(
  db: Db,
  platformUserId: string,
  type: AccountTokenType,
  at: Date,
): Promise<void> {
  await db
    .update(accountTokens)
    .set({ status: "revoked", usedAt: at, updatedAt: new Date() })
    .where(
      and(
        eq(accountTokens.platformUserId, platformUserId),
        eq(accountTokens.type, type),
        eq(accountTokens.status, "pending"),
      ),
    );
}

/** Re-issue semantics scoped to ONE target: older pending tokens of the
 *  type die first, but only those aimed at the same address — verifying
 *  one mailbox must never burn a live verification link for another. */
export async function revokePendingAccountTokensForTarget(
  db: Db,
  platformUserId: string,
  type: AccountTokenType,
  targetEmail: string,
  at: Date,
): Promise<void> {
  await db
    .update(accountTokens)
    .set({ status: "revoked", usedAt: at, updatedAt: new Date() })
    .where(
      and(
        eq(accountTokens.platformUserId, platformUserId),
        eq(accountTokens.type, type),
        eq(accountTokens.targetEmail, targetEmail),
        eq(accountTokens.status, "pending"),
      ),
    );
}

// ── MFA recovery codes ────────────────────────────────────────────────

export type MfaRecoveryCodeRow = typeof mfaRecoveryCodes.$inferSelect;

/** Re-enrollment replaces the whole set — old codes die (DELETE grant). */
export async function replaceMfaRecoveryCodes(
  db: Db,
  platformUserId: string,
  codeHashes: string[],
): Promise<void> {
  await db
    .delete(mfaRecoveryCodes)
    .where(eq(mfaRecoveryCodes.platformUserId, platformUserId));
  if (codeHashes.length === 0) return;
  await db
    .insert(mfaRecoveryCodes)
    .values(codeHashes.map((codeHash) => ({ platformUserId, codeHash })));
}

export async function listUnusedMfaRecoveryCodes(
  db: Db,
  platformUserId: string,
): Promise<MfaRecoveryCodeRow[]> {
  return db
    .select()
    .from(mfaRecoveryCodes)
    .where(
      and(
        eq(mfaRecoveryCodes.platformUserId, platformUserId),
        isNull(mfaRecoveryCodes.usedAt),
      ),
    )
    .orderBy(mfaRecoveryCodes.createdAt, mfaRecoveryCodes.id);
}

/**
 * Single-use consume — the column-level `used_at` UPDATE grant. The
 * `used_at IS NULL` predicate makes a concurrent second submission lose:
 * `false` = already consumed.
 */
export async function consumeMfaRecoveryCode(
  db: Db,
  id: string,
  at: Date,
): Promise<boolean> {
  const rows = await db
    .update(mfaRecoveryCodes)
    .set({ usedAt: at })
    .where(and(eq(mfaRecoveryCodes.id, id), isNull(mfaRecoveryCodes.usedAt)))
    .returning({ id: mfaRecoveryCodes.id });
  return rows.length > 0;
}

// ── Tenant membership index ───────────────────────────────────────────

export type TenantMembershipRow = typeof tenantMemberships.$inferSelect;
export type MembershipStatus = TenantMembershipRow["status"];

/** Idempotent index write — insert or converge on (account, tenant). */
export async function upsertTenantMembership(
  db: Db,
  input: {
    platformUserId: string;
    tenantId: string;
    businessUserId: string;
    status: MembershipStatus;
  },
): Promise<void> {
  await db
    .insert(tenantMemberships)
    .values(input)
    .onConflictDoUpdate({
      target: [tenantMemberships.platformUserId, tenantMemberships.tenantId],
      set: {
        businessUserId: input.businessUserId,
        status: input.status,
        updatedAt: new Date(),
      },
    });
}

export async function deleteTenantMembership(
  db: Db,
  platformUserId: string,
  tenantId: string,
): Promise<number> {
  const rows = await db
    .delete(tenantMemberships)
    .where(
      and(
        eq(tenantMemberships.platformUserId, platformUserId),
        eq(tenantMemberships.tenantId, tenantId),
      ),
    )
    .returning({ id: tenantMemberships.id });
  return rows.length;
}

export interface MembershipListing {
  tenantId: string;
  slug: string;
  name: string;
  tenantStatus: string;
  businessUserId: string;
  status: MembershipStatus;
  lastAccessedAt: Date | null;
}

/** The picker's read — memberships joined to live tenant rows. */
export async function listMembershipsForAccount(
  db: Db,
  platformUserId: string,
): Promise<MembershipListing[]> {
  return db
    .select({
      tenantId: tenantMemberships.tenantId,
      slug: tenants.slug,
      name: tenants.name,
      tenantStatus: tenants.status,
      businessUserId: tenantMemberships.businessUserId,
      status: tenantMemberships.status,
      lastAccessedAt: tenantMemberships.lastAccessedAt,
    })
    .from(tenantMemberships)
    .innerJoin(tenants, eq(tenants.id, tenantMemberships.tenantId))
    .where(
      and(
        eq(tenantMemberships.platformUserId, platformUserId),
        isNull(tenants.deletedAt),
      ),
    )
    .orderBy(desc(tenantMemberships.lastAccessedAt), tenants.name);
}

/** The reconcile job's per-tenant index view. */
export async function listMembershipsForTenant(
  db: Db,
  tenantId: string,
): Promise<TenantMembershipRow[]> {
  return db
    .select()
    .from(tenantMemberships)
    .where(eq(tenantMemberships.tenantId, tenantId));
}

export async function touchMembershipLastAccessed(
  db: Db,
  platformUserId: string,
  tenantId: string,
  at: Date,
): Promise<void> {
  await db
    .update(tenantMemberships)
    .set({ lastAccessedAt: at, updatedAt: new Date() })
    .where(
      and(
        eq(tenantMemberships.platformUserId, platformUserId),
        eq(tenantMemberships.tenantId, tenantId),
      ),
    );
}

/** Non-revoked memberships — the Account-erasure precondition (03 §11). */
export async function countMembershipsForAccount(
  db: Db,
  platformUserId: string,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(tenantMemberships)
    .where(eq(tenantMemberships.platformUserId, platformUserId));
  return row?.n ?? 0;
}

// ── Operator grants ───────────────────────────────────────────────────

export type PlatformOperatorGrantRow =
  typeof platformOperatorGrants.$inferSelect;

export async function insertOperatorGrant(
  db: Db,
  input: {
    platformUserId: string;
    role: "operator" | "support";
    grantedBy?: string | null;
  },
): Promise<PlatformOperatorGrantRow | undefined> {
  const [row] = await db
    .insert(platformOperatorGrants)
    .values({
      platformUserId: input.platformUserId,
      role: input.role,
      grantedBy: input.grantedBy ?? null,
    })
    .onConflictDoNothing()
    .returning();
  return row;
}

export async function listLiveOperatorGrants(
  db: Db,
  platformUserId: string,
): Promise<PlatformOperatorGrantRow[]> {
  return db
    .select()
    .from(platformOperatorGrants)
    .where(
      and(
        eq(platformOperatorGrants.platformUserId, platformUserId),
        isNull(platformOperatorGrants.revokedAt),
      ),
    );
}

export async function revokeOperatorGrant(
  db: Db,
  platformUserId: string,
  role: "operator" | "support",
  at: Date,
): Promise<void> {
  await db
    .update(platformOperatorGrants)
    .set({ revokedAt: at, updatedAt: new Date() })
    .where(
      and(
        eq(platformOperatorGrants.platformUserId, platformUserId),
        eq(platformOperatorGrants.role, role),
        isNull(platformOperatorGrants.revokedAt),
      ),
    );
}

// ── Account auth events (append-only telemetry + lockout store) ───────

export type AccountAuthEventRow = typeof accountAuthEvents.$inferSelect;
/** The `account_auth_events.event_type` vocabulary (migration 0012). */
export type AccountAuthEventType = AccountAuthEventRow["eventType"];

export interface InsertAccountAuthEventInput {
  platformUserId?: string | null;
  emailAttempted?: string | null;
  eventType: AccountAuthEventType;
  success: boolean;
  failureReason?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export async function insertAccountAuthEvent(
  db: Db,
  input: InsertAccountAuthEventInput,
): Promise<void> {
  await db.insert(accountAuthEvents).values({
    platformUserId: input.platformUserId ?? null,
    emailAttempted: input.emailAttempted ?? null,
    eventType: input.eventType,
    success: input.success,
    failureReason: input.failureReason ?? null,
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });
}

/**
 * The progressive-lockout count (07 §1, adr/0008): failed `login` rows
 * for (account, ip) since the window start. `ip` NULL counts NULL-ip
 * rows (the in-process callers always carry one). Served by
 * `account_auth_events_lockout_idx`.
 */
export async function countRecentFailedLogins(
  db: Db,
  input: { platformUserId: string; ip: string | null; since: Date },
): Promise<{ count: number; latestAt: Date | null }> {
  const [row] = await db
    .select({
      n: count(),
      latestAt: sql<string | null>`max(${accountAuthEvents.createdAt})`,
    })
    .from(accountAuthEvents)
    .where(
      and(
        eq(accountAuthEvents.platformUserId, input.platformUserId),
        input.ip === null
          ? isNull(accountAuthEvents.ip)
          : sql`${accountAuthEvents.ip} = ${input.ip}::inet`,
        gte(accountAuthEvents.createdAt, input.since),
        eq(accountAuthEvents.eventType, "login"),
        eq(accountAuthEvents.success, false),
      ),
    );
  return {
    count: row?.n ?? 0,
    latestAt:
      row?.latestAt === null || row?.latestAt === undefined
        ? null
        : new Date(row.latestAt),
  };
}

/** Telemetry read — admin/security views and spec assertions. */
export async function listAccountAuthEvents(
  db: Db,
  filter: {
    platformUserId?: string;
    eventType?: AccountAuthEventType;
    emailAttempted?: string;
  } = {},
): Promise<AccountAuthEventRow[]> {
  return db
    .select()
    .from(accountAuthEvents)
    .where(
      and(
        ...(filter.platformUserId === undefined
          ? []
          : [eq(accountAuthEvents.platformUserId, filter.platformUserId)]),
        ...(filter.eventType === undefined
          ? []
          : [eq(accountAuthEvents.eventType, filter.eventType)]),
        ...(filter.emailAttempted === undefined
          ? []
          : [eq(accountAuthEvents.emailAttempted, filter.emailAttempted)]),
      ),
    )
    .orderBy(accountAuthEvents.createdAt, accountAuthEvents.id);
}

// ── Platform settings (spec 03 §2 PlatformSetting) ────────────────────

/** One platform setting's JSON value — e.g. `account.password_policy`. */
export async function findPlatformSetting(
  db: Db,
  key: string,
): Promise<unknown> {
  const [row] = await db
    .select({ value: platformSettings.value })
    .from(platformSettings)
    .where(eq(platformSettings.key, key))
    .limit(1);
  return row?.value;
}

export async function upsertPlatformSetting(
  db: Db,
  key: string,
  value: unknown,
): Promise<void> {
  await db
    .insert(platformSettings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: platformSettings.key,
      set: { value, updatedAt: new Date() },
    });
}

export async function deletePlatformSetting(
  db: Db,
  key: string,
): Promise<void> {
  await db.delete(platformSettings).where(eq(platformSettings.key, key));
}

// ── Platform DEKs (spec 03 §2 PlatformDek) ────────────────────────────

export type PlatformDekRow = typeof platformDeks.$inferSelect;

export async function findActivePlatformDek(
  db: Db,
  purpose: string,
): Promise<PlatformDekRow | undefined> {
  const [row] = await db
    .select()
    .from(platformDeks)
    .where(
      and(eq(platformDeks.purpose, purpose), eq(platformDeks.status, "active")),
    );
  return row;
}

/** Active first, then mid-rotation 'retired' stragglers. */
export async function listDecryptablePlatformDeks(
  db: Db,
  purpose: string,
): Promise<PlatformDekRow[]> {
  const rows = await db
    .select()
    .from(platformDeks)
    .where(
      and(
        eq(platformDeks.purpose, purpose),
        inArray(platformDeks.status, ["active", "retired"]),
      ),
    )
    .orderBy(platformDeks.createdAt);
  return rows.sort((a, b) =>
    a.status === b.status ? 0 : a.status === "active" ? -1 : 1,
  );
}

/** Claim-insert — the partial unique arbitrates concurrent ensures. */
export async function insertPlatformDek(
  db: Db,
  input: { purpose: string; wrappedDek: string; kekId: string },
): Promise<PlatformDekRow | undefined> {
  const [row] = await db
    .insert(platformDeks)
    .values({ ...input, status: "active" })
    .onConflictDoNothing()
    .returning();
  return row;
}

/** KEK-rotation worklist: decryptable rows stamped with another KEK. */
export async function listPlatformDeksForRewrap(
  db: Db,
  kekId: string,
): Promise<PlatformDekRow[]> {
  return db
    .select()
    .from(platformDeks)
    .where(
      and(
        inArray(platformDeks.status, ["active", "retired"]),
        ne(platformDeks.kekId, kekId),
      ),
    );
}

export async function updatePlatformDekWrap(
  db: Db,
  id: string,
  input: { wrappedDek: string; kekId: string },
): Promise<void> {
  await db
    .update(platformDeks)
    .set({ ...input, rotatedAt: new Date() })
    .where(eq(platformDeks.id, id));
}
