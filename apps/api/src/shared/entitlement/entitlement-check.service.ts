import { Inject, Injectable } from "@nestjs/common";

import { TenantContext } from "../tenancy/tenant-context.js";
import { EntitlementRepository } from "./entitlement.repository.js";
import {
  isFeatureEnabled,
  snapshotStatus,
  type EntitlementSnapshot,
  type EntitlementStatus,
} from "./snapshot.js";

/**
 * The request-time feature-check primitive (P1-T6, spec 02 §6 / 14 §4) —
 * the ONLY object domain buckets (`platform/`, `hrm/`, …) use to answer
 * "is this feature on for this tenant". It reads the cached
 * `TenantSetting` snapshot through `withTenant()` — the business-DB
 * path — and NEVER touches catalog: there is no platform-executor edge
 * to inject here, so a zero-catalog-read hot path is structural, not
 * conventional (the spec proves it by booting the service in a module
 * where `PLATFORM_EXECUTOR` does not exist).
 *
 * Semantics per adr/0005 — "never hard-fail": `hasFeature` always
 * returns a boolean. Missing snapshot or unknown key → `false`
 * (fail-closed for gating — an unlisted feature is not entitled).
 * Features stay on through `graceDeadline`; past it, gated features
 * answer false while the deployment keeps serving — soft deny, never a
 * lockout. Enforcement consumers (module registration, guards, usage
 * ceilings, push-relay, mobile license) land in later cards; this card
 * ships the check itself.
 *
 * `hasFeature(key)` uses the ambient `TenantContext` (request path);
 * `hasFeatureFor(tenantId, key)` is the job path — a carried tenant id
 * with no request in flight (adr/0007 cond 11).
 *
 * Cost note: every check is one `withTenant` transaction + one
 * `getTenantSetting` read — a consumer checking N features pays N
 * transactions. Fine for the primitive; when real consumers land,
 * batch as `hasFeatures(keys)` or memo the snapshot per request (the
 * snapshot read is the unit of work, not the key lookup).
 */
@Injectable()
export class EntitlementCheckService {
  constructor(
    @Inject(EntitlementRepository)
    private readonly repository: EntitlementRepository,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  /** The ambient tenant's cached snapshot (undefined = never resolved). */
  async snapshot(): Promise<EntitlementSnapshot | undefined> {
    const { tenantId } = this.context.require();
    return this.repository.readSnapshotFor(tenantId);
  }

  async snapshotFor(
    tenantId: string,
  ): Promise<EntitlementSnapshot | undefined> {
    return this.repository.readSnapshotFor(tenantId);
  }

  /** `active | grace | expired | none` for the ambient tenant. */
  async status(now = new Date()): Promise<EntitlementStatus> {
    return snapshotStatus(await this.snapshot(), now);
  }

  async statusFor(
    tenantId: string,
    now = new Date(),
  ): Promise<EntitlementStatus> {
    return snapshotStatus(await this.snapshotFor(tenantId), now);
  }

  /** Is `key` (`module:<name>` / `cap:<name>`) on for the ambient tenant? */
  async hasFeature(key: string, now = new Date()): Promise<boolean> {
    return isFeatureEnabled(await this.snapshot(), key, now);
  }

  async hasFeatureFor(
    tenantId: string,
    key: string,
    now = new Date(),
  ): Promise<boolean> {
    return isFeatureEnabled(await this.snapshotFor(tenantId), key, now);
  }
}
