import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";

import {
  MEMBERSHIP_INDEX,
  membershipStatusFor,
  type MembershipIndex,
} from "../../shared/auth/account-ports.js";
import { TenantAccessRepository } from "../../shared/auth/tenant-access.repository.js";
import { JobRunnerService } from "../../shared/jobs/job-runner.service.js";

export const MEMBERSHIP_RECONCILE_JOB = "membership.reconcile";

/**
 * The membership-index reconcile job (adr/0008, `14` §2): the index is
 * DERIVED — this job rebuilds one tenant's slice from the authoritative
 * principals (read through the shared/ `withTenant()` repository) and
 * resyncs the catalog index through MEMBERSHIP_INDEX: missing rows are
 * added, a drifted principal id/status is fixed, and orphans (no
 * principal, or a revoked one — anonymised principals have no row) are
 * deleted. Registered on the per-tenant job runner, so every active
 * tenant converges on its own cadence; `reconcileTenant` is also the
 * operator/spec entry point.
 */
@Injectable()
export class MembershipReconcileService implements OnModuleInit {
  constructor(
    @Inject(TenantAccessRepository)
    private readonly access: TenantAccessRepository,
    @Inject(MEMBERSHIP_INDEX) private readonly memberships: MembershipIndex,
    @Inject(JobRunnerService) private readonly runner: JobRunnerService,
  ) {}

  onModuleInit(): void {
    this.runner.registerHandler(MEMBERSHIP_RECONCILE_JOB, async (ctx) => {
      await this.reconcileTenant(ctx.tenantId);
    });
  }

  async reconcileTenant(
    tenantId: string,
  ): Promise<{ added: number; updated: number; removed: number }> {
    const principals = await this.access.listAccountLinkedPrincipals(tenantId);
    const desired = new Map<
      string,
      {
        userId: string;
        status: NonNullable<ReturnType<typeof membershipStatusFor>>;
      }
    >();
    for (const p of principals) {
      const status = membershipStatusFor(p.status);
      if (status === undefined) continue;
      if (p.userType !== "user" && p.userType !== "support") continue;
      desired.set(p.accountId, { userId: p.userId, status });
    }
    const current = new Map(
      (await this.memberships.listForTenant(tenantId)).map((m) => [
        m.accountId,
        m,
      ]),
    );
    let added = 0;
    let updated = 0;
    let removed = 0;
    for (const [accountId, want] of desired) {
      const have = current.get(accountId);
      if (
        have !== undefined &&
        have.businessUserId === want.userId &&
        have.status === want.status
      ) {
        continue;
      }
      await this.memberships.upsert({
        accountId,
        tenantId,
        businessUserId: want.userId,
        status: want.status,
      });
      if (have === undefined) added += 1;
      else updated += 1;
    }
    for (const accountId of current.keys()) {
      if (desired.has(accountId)) continue;
      await this.memberships.remove(accountId, tenantId);
      removed += 1;
    }
    return { added, updated, removed };
  }
}
