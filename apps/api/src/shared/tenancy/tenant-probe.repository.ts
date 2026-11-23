import { Inject, Injectable } from "@nestjs/common";

import { countTenantUsers } from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "./tenant-context.js";

/**
 * The end-to-end proof read for the executor layer (P1-T2 non-goal
 * scope — "one business read to prove the `withTenant()` path"): the
 * repository shape every bucket will take — it is handed ONLY the
 * constructed `TenantExecutor` (no pool, no driver) plus the ambient
 * `TenantContext`. RLS makes the count exactly the resolved tenant's
 * rows; an unset context sees zero.
 *
 * Jobs re-establish context by wrapping this call in
 * `TenantContext.run({ tenantId, source: "job" }, …)` — the repository
 * never knows where the context came from (adr/0007 cond 11).
 */
@Injectable()
export class TenantProbeRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  countVisibleUsers(): Promise<number> {
    const { tenantId } = this.context.require();
    return this.executor.withTenant(tenantId, (tx) => countTenantUsers(tx));
  }
}
