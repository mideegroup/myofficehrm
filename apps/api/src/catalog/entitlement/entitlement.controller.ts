import { Body, Controller, Inject, Post, Req } from "@nestjs/common";

import type { DataEnvelope } from "@myofficehrm/contracts";

import { RequiresPermissions } from "../../shared/auth/decorators.js";
import { parseSetupBody } from "../provisioning/provisioning.dto.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import {
  snapshotStatus,
  type EntitlementSnapshot,
} from "../../shared/entitlement/snapshot.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { licenseBody } from "./entitlement.dto.js";
import { EntitlementService } from "./entitlement.service.js";

interface EntitlementData {
  snapshot: EntitlementSnapshot;
  status: string;
}

/**
 * The entitlement admin surface (P1-T6, spec 12 §4 + 14 §4):
 *
 *   POST /entitlement/license — self-hosted license-token upload:
 *     offline signature verify → store token + write the snapshot
 *     (a bad signature never writes). SaaS refuses — the source there
 *     is the catalog `Entitlement` row (ENTITLEMENT_SOURCE_MISMATCH).
 *   POST /entitlement/refresh — the explicit invalidation seam
 *     (adr/0005): re-resolve the topology's source and rewrite the
 *     snapshot — what an operator calls after a catalog entitlement
 *     change (SaaS) or when checking a stored token's status.
 *
 * Both routes are tenant-resolved (the middleware supplies the context
 * the `withTenant()` writes run under) and require an authenticated
 * principal holding `settings:write` — the tenant-admin operation gate.
 * The recorded gate choice (adr/0005): the vendor signature is the
 * authenticity barrier; `settings:write` is the authorization layer.
 * `PROVISIONING_SETUP_TOKEN` is deliberately NOT reused — it scopes the
 * provisioning birth gate, not ongoing admin operations; the scriptable
 * operator path is `pnpm api entitlement upload --file …` instead.
 */
@Controller("entitlement")
export class EntitlementController {
  constructor(
    @Inject(EntitlementService)
    private readonly entitlement: EntitlementService,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  @Post("license")
  @RequiresPermissions("settings:write")
  async uploadLicense(
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<EntitlementData>> {
    const { token } = parseSetupBody(licenseBody, body);
    const { tenantId } = this.context.require();
    const snapshot = await this.entitlement.uploadLicense(tenantId, token);
    return {
      data: { snapshot, status: snapshotStatus(snapshot, new Date()) },
      requestId: request.requestId ?? resolveRequestId(request),
    };
  }

  @Post("refresh")
  @RequiresPermissions("settings:write")
  async refresh(
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<EntitlementData>> {
    const { tenantId } = this.context.require();
    const snapshot = await this.entitlement.refreshSnapshot(tenantId);
    return {
      data: { snapshot, status: snapshotStatus(snapshot, new Date()) },
      requestId: request.requestId ?? resolveRequestId(request),
    };
  }
}
