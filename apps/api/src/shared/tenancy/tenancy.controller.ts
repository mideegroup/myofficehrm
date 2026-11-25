import type { DataEnvelope } from "@myofficehrm/contracts";
import { Controller, Get, Inject, Req } from "@nestjs/common";

import {
  resolveRequestId,
  type RequestWithId,
} from "../request-id/request-id.interceptor.js";
import { TenantContext } from "./tenant-context.js";
import { TenantProbeRepository } from "./tenant-probe.repository.js";

interface TenancyContextData {
  tenant: { id: string; slug?: string; name?: string; source: string };
  /** `business.users` rows visible under the resolved tenant context. */
  userCount: number;
}

/**
 * Executor-layer proof endpoint (P1-T2): the returned tenant identity
 * came from request → `catalog.tenants` via the platform executor
 * (resolution); `userCount` comes from `business.users` via
 * `withTenant()` — both paths exercised end-to-end in one read.
 */
@Controller("tenancy")
export class TenancyController {
  constructor(
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(TenantProbeRepository)
    private readonly probe: TenantProbeRepository,
  ) {}

  @Get("context")
  async getContext(
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<TenancyContextData>> {
    const { tenantId, slug, name, source } = this.context.require();
    const userCount = await this.probe.countVisibleUsers();
    return {
      data: {
        tenant: {
          id: tenantId,
          ...(slug === undefined ? {} : { slug }),
          ...(name === undefined ? {} : { name }),
          source,
        },
        userCount,
      },
      requestId: request.requestId ?? resolveRequestId(request),
    };
  }
}
