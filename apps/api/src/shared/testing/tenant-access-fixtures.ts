import { randomUUID } from "node:crypto";

import { Global, Module, type DynamicModule } from "@nestjs/common";

import {
  MEMBERSHIP_INDEX,
  PLATFORM_SESSION_DIRECTORY,
  type AccountCredentialFacts,
  type LivePlatformSession,
  type MembershipIndex,
  type MembershipIndexEntry,
  type MembershipIndexStatus,
  type PlatformSessionDirectory,
} from "../auth/account-ports.js";
import type { AuthRepository } from "../auth/auth.repository.js";
import type { AuthTokenService } from "../auth/auth.tokens.js";

/**
 * Spec doubles for the adr/0008 cross-store ports — the
 * `InMemoryTenantKeyStore` posture: DB-gated specs that boot SharedModule
 * + a domain module (no CatalogModule — the element matrix bars them from
 * it) register these so the shared `AuthGuard` can verify the parent
 * platform session of the tenant tokens they mint. Test infrastructure
 * only — no product module imports this file.
 */
export class InMemoryPlatformSessionDirectory implements PlatformSessionDirectory {
  private readonly live = new Map<string, LivePlatformSession>();

  register(
    platformSessionId: string,
    accountId: string,
    opts: {
      mfaVerifiedAt?: Date | null;
      account?: Partial<AccountCredentialFacts>;
    } = {},
  ): void {
    this.live.set(platformSessionId, {
      accountId,
      mfaVerifiedAt: opts.mfaVerifiedAt ?? null,
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      account: {
        mfaEnabled: false,
        passwordProfileLength: null,
        passwordProfileClasses: null,
        lastPasswordChangeAt: null,
        ...opts.account,
      },
    });
  }

  revoke(platformSessionId: string): void {
    this.live.delete(platformSessionId);
  }

  isLive(platformSessionId: string): Promise<LivePlatformSession | undefined> {
    return Promise.resolve(this.live.get(platformSessionId));
  }
}

export class InMemoryMembershipIndex implements MembershipIndex {
  readonly rows = new Map<
    string,
    {
      accountId: string;
      tenantId: string;
      businessUserId: string;
      status: MembershipIndexStatus;
    }
  >();

  upsert(input: {
    accountId: string;
    tenantId: string;
    businessUserId: string;
    status: MembershipIndexStatus;
  }): Promise<void> {
    this.rows.set(`${input.accountId}|${input.tenantId}`, input);
    return Promise.resolve();
  }

  remove(accountId: string, tenantId: string): Promise<void> {
    this.rows.delete(`${accountId}|${tenantId}`);
    return Promise.resolve();
  }

  listForAccount(accountId: string): Promise<MembershipIndexEntry[]> {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((r) => r.accountId === accountId)
        .map((r) => ({
          tenantId: r.tenantId,
          slug: r.tenantId,
          name: r.tenantId,
          tenantStatus: "active",
          businessUserId: r.businessUserId,
          status: r.status,
          lastAccessedAt: null,
        })),
    );
  }

  listForTenant(tenantId: string) {
    return Promise.resolve(
      [...this.rows.values()]
        .filter((r) => r.tenantId === tenantId)
        .map(({ accountId, businessUserId, status }) => ({
          accountId,
          businessUserId,
          status,
        })),
    );
  }

  touchLastAccessed(): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * A `@Global()` module binding the two port doubles — add it to a spec's
 * test module imports. Returns the module + the instances so the spec
 * can register/revoke platform sessions.
 */
export function specAccountPortsModule(): {
  module: DynamicModule;
  directory: InMemoryPlatformSessionDirectory;
  memberships: InMemoryMembershipIndex;
} {
  const directory = new InMemoryPlatformSessionDirectory();
  const memberships = new InMemoryMembershipIndex();
  @Global()
  @Module({})
  class SpecAccountPortsModule {}
  return {
    module: {
      module: SpecAccountPortsModule,
      global: true,
      providers: [
        { provide: PLATFORM_SESSION_DIRECTORY, useValue: directory },
        { provide: MEMBERSHIP_INDEX, useValue: memberships },
      ],
      exports: [PLATFORM_SESSION_DIRECTORY, MEMBERSHIP_INDEX],
    },
    directory,
    memberships,
  };
}

/**
 * Mint a tenant session + `aud=tenant` access token for an EXISTING
 * active principal — the rows `select-tenant` would produce, without the
 * catalog Account (the platform session is registered in the in-memory
 * directory). Call inside `TenantContext.run(tenantId, …)`.
 */
export async function mintTenantAccess(
  deps: {
    authRepo: AuthRepository;
    tokens: AuthTokenService;
    directory?: InMemoryPlatformSessionDirectory;
  },
  input: {
    tenantId: string;
    userId: string;
    accountId: string;
    platformSessionId?: string;
    expiresInMs?: number;
  },
): Promise<{
  accessToken: string;
  sessionId: string;
  platformSessionId: string;
}> {
  const platformSessionId = input.platformSessionId ?? randomUUID();
  deps.directory?.register(platformSessionId, input.accountId);
  const now = Date.now();
  const expiresAt = new Date(now + (input.expiresInMs ?? 60 * 60 * 1000));
  const session = await deps.authRepo.createSession({
    userId: input.userId,
    platformSessionId,
    lastUsedAt: new Date(now),
    idleExpiresAt: expiresAt,
    expiresAt,
  });
  const accessToken = await deps.tokens.signTenantAccessToken({
    sub: input.userId,
    acct: input.accountId,
    tid: input.tenantId,
    sid: session.id,
    psid: platformSessionId,
  });
  return { accessToken, sessionId: session.id, platformSessionId };
}
