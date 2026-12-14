/**
 * Cross-store ports for the auth path (adr/0008, spec 03 §11) — the
 * `TENANT_DIRECTORY` pattern: `shared/` defines the interface + DI
 * token, `catalog/accounts` implements it over the platform executor,
 * and a `@Global()` module exports only the token. `shared/` never
 * imports the platform executor; business buckets see the interface.
 */

/** `PLATFORM_SESSION_DIRECTORY` — platform-session liveness (psid). */
export const PLATFORM_SESSION_DIRECTORY = "PLATFORM_SESSION_DIRECTORY" as const;

export interface LivePlatformSession {
  /** The Account the session belongs to. */
  accountId: string;
  /** Set when the second factor passed for this session. */
  mfaVerifiedAt: Date | null;
  expiresAt: Date;
  /** The Account's non-secret credential facts the tenant entry policy
   *  evaluates (adr/0008) — never the hash or the TOTP secret. */
  account: AccountCredentialFacts;
}

export interface AccountCredentialFacts {
  mfaEnabled: boolean;
  passwordProfileLength: number | null;
  passwordProfileClasses: number | null;
  lastPasswordChangeAt: Date | null;
}

export interface PlatformSessionDirectory {
  /**
   * The session is live — not revoked, not expired — AND its Account is
   * `active`; `undefined` otherwise. Global sign-out, password change and
   * Account disable revoke platform sessions, so every tenant session
   * derived from one dies at the guard's next read.
   */
  isLive(platformSessionId: string): Promise<LivePlatformSession | undefined>;
}

/** `MEMBERSHIP_INDEX` — the derived Account → tenant picker index. */
export const MEMBERSHIP_INDEX = "MEMBERSHIP_INDEX" as const;

export type MembershipIndexStatus = "invited" | "active" | "disabled";

export interface MembershipIndexEntry {
  tenantId: string;
  slug: string;
  name: string;
  tenantStatus: string;
  businessUserId: string;
  status: MembershipIndexStatus;
  lastAccessedAt: Date | null;
}

export interface MembershipIndex {
  /** Idempotent link write — insert or converge (account, tenant). */
  upsert(input: {
    accountId: string;
    tenantId: string;
    businessUserId: string;
    status: MembershipIndexStatus;
  }): Promise<void>;
  /** Unlink — revoked/anonymised principals have no row. */
  remove(accountId: string, tenantId: string): Promise<void>;
  /** The picker read (live tenants only). */
  listForAccount(accountId: string): Promise<MembershipIndexEntry[]>;
  /** The reconcile job's per-tenant index view. */
  listForTenant(tenantId: string): Promise<
    {
      accountId: string;
      businessUserId: string;
      status: MembershipIndexStatus;
    }[]
  >;
  /** Best-effort select-tenant stamp. */
  touchLastAccessed(accountId: string, tenantId: string): Promise<void>;
}

/**
 * The principal status → index mirror (03 §2): `revoked` principals
 * have no row; every other live status mirrors 1:1.
 */
export function membershipStatusFor(
  principalStatus: string,
): MembershipIndexStatus | undefined {
  return principalStatus === "invited" ||
    principalStatus === "active" ||
    principalStatus === "disabled"
    ? principalStatus
    : undefined;
}
