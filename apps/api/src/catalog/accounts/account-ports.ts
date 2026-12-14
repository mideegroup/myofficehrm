import { Inject, Injectable } from "@nestjs/common";

import {
  deleteTenantMembership,
  findLivePlatformSession,
  listMembershipsForAccount,
  listMembershipsForTenant,
  touchMembershipLastAccessed,
  upsertTenantMembership,
  type PlatformExecutor,
} from "@myofficehrm/db-catalog";

import type {
  LivePlatformSession,
  MembershipIndex,
  MembershipIndexEntry,
  MembershipIndexStatus,
  PlatformSessionDirectory,
} from "../../shared/auth/account-ports.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";

/**
 * `PLATFORM_SESSION_DIRECTORY` implementation (adr/0008) — one indexed
 * catalog read through the platform executor: the platform session is
 * live (not revoked, not expired) AND its Account is `active`. No
 * cache: revocation latency is the read itself (the adr's default).
 */
@Injectable()
export class CatalogPlatformSessionDirectory implements PlatformSessionDirectory {
  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly executor: PlatformExecutor,
  ) {}

  async isLive(
    platformSessionId: string,
  ): Promise<LivePlatformSession | undefined> {
    if (!/^[0-9a-f-]{36}$/i.test(platformSessionId)) return undefined;
    const row = await this.executor.run((db) =>
      findLivePlatformSession(db, platformSessionId, new Date()),
    );
    return row === undefined
      ? undefined
      : {
          accountId: row.platformUserId,
          mfaVerifiedAt: row.mfaVerifiedAt,
          expiresAt: row.expiresAt,
          account: {
            mfaEnabled: row.mfaEnabled,
            passwordProfileLength: row.passwordProfileLength,
            passwordProfileClasses: row.passwordProfileClasses,
            lastPasswordChangeAt: row.lastPasswordChangeAt,
          },
        };
  }
}

/**
 * `MEMBERSHIP_INDEX` implementation (adr/0008) — the derived Account →
 * tenant picker index (`catalog.tenant_memberships`). Written after the
 * business commit on every account↔principal link/unlink; the
 * reconcile job repairs drift. Never authoritative.
 */
@Injectable()
export class CatalogMembershipIndex implements MembershipIndex {
  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly executor: PlatformExecutor,
  ) {}

  async upsert(input: {
    accountId: string;
    tenantId: string;
    businessUserId: string;
    status: MembershipIndexStatus;
  }): Promise<void> {
    await this.executor.run((db) =>
      upsertTenantMembership(db, {
        platformUserId: input.accountId,
        tenantId: input.tenantId,
        businessUserId: input.businessUserId,
        status: input.status,
      }),
    );
  }

  async remove(accountId: string, tenantId: string): Promise<void> {
    await this.executor.run((db) =>
      deleteTenantMembership(db, accountId, tenantId),
    );
  }

  listForAccount(accountId: string): Promise<MembershipIndexEntry[]> {
    return this.executor.run((db) => listMembershipsForAccount(db, accountId));
  }

  async listForTenant(tenantId: string): Promise<
    {
      accountId: string;
      businessUserId: string;
      status: MembershipIndexStatus;
    }[]
  > {
    const rows = await this.executor.run((db) =>
      listMembershipsForTenant(db, tenantId),
    );
    return rows.map((r) => ({
      accountId: r.platformUserId,
      businessUserId: r.businessUserId,
      status: r.status,
    }));
  }

  async touchLastAccessed(accountId: string, tenantId: string): Promise<void> {
    await this.executor.run((db) =>
      touchMembershipLastAccessed(db, accountId, tenantId, new Date()),
    );
  }
}
