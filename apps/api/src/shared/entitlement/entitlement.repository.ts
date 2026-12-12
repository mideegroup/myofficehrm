import { Inject, Injectable } from "@nestjs/common";

import {
  deleteTenantSettings,
  getTenantSetting,
  SYSTEM_PRINCIPAL_ID,
  upsertTenantSetting,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import {
  ENTITLEMENT_LICENSE_KEY,
  ENTITLEMENT_SNAPSHOT_KEY,
  readSnapshotValue,
  type EntitlementSnapshot,
} from "./snapshot.js";

/**
 * The `TenantSetting` persistence seam for entitlements (P1-T6,
 * spec 03 §8) — the business-DB half of the resolver: snapshot + the
 * uploaded license token live here, written and read through
 * `withTenant()` only (the TenantSeedRepository/AuthRepository
 * pattern — `catalog/` orchestrators cannot touch `db-business`, so
 * the cross-executor edge lands in `shared/`).
 *
 * Two well-known keys (adr/0005):
 *   `entitlement.snapshot`  — the cached feature snapshot every
 *                           request-time check reads;
 *   `entitlement.license`   — `{ token, uploadedAt }`: the uploaded
 *                           signed license token (self-hosted source —
 *                           kept so a refresh can re-verify offline).
 *
 * Ambient-tenant methods follow `TenantContext` (request middleware or
 * job `run()`); `*For(tenantId)` variants are the job/provisioning path
 * (adr/0007 cond 11 — a carried tenant id, no request).
 */
@Injectable()
export class EntitlementRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  /** The cached snapshot for the ambient tenant — `undefined` if never resolved. */
  async readSnapshot(): Promise<EntitlementSnapshot | undefined> {
    const { tenantId } = this.context.require();
    return this.readSnapshotFor(tenantId);
  }

  async readSnapshotFor(
    tenantId: string,
  ): Promise<EntitlementSnapshot | undefined> {
    return this.executor.withTenant(tenantId, async (tx) => {
      const row = await getTenantSetting(tx, ENTITLEMENT_SNAPSHOT_KEY);
      return row === undefined ? undefined : readSnapshotValue(row.value);
    });
  }

  /** Write (or rewrite) the snapshot — upsert on (tenant_id, key). */
  async writeSnapshotFor(
    tenantId: string,
    snapshot: EntitlementSnapshot,
  ): Promise<void> {
    return this.executor.withTenant(tenantId, (tx) =>
      upsertTenantSetting(
        tx,
        tenantId,
        ENTITLEMENT_SNAPSHOT_KEY,
        snapshot,
        SYSTEM_PRINCIPAL_ID,
      ),
    );
  }

  /** The stored license token (self-hosted) — `undefined` if none uploaded. */
  async readLicenseTokenFor(
    tenantId: string,
  ): Promise<{ token: string; uploadedAt: string } | undefined> {
    return this.executor.withTenant(tenantId, async (tx) => {
      const row = await getTenantSetting(tx, ENTITLEMENT_LICENSE_KEY);
      if (row === undefined) return undefined;
      const v = row.value;
      if (
        typeof v === "object" &&
        v !== null &&
        typeof (v as { token?: unknown }).token === "string"
      ) {
        const rec = v as { token: string; uploadedAt?: unknown };
        return {
          token: rec.token,
          uploadedAt: typeof rec.uploadedAt === "string" ? rec.uploadedAt : "",
        };
      }
      return undefined;
    });
  }

  /**
   * Persist the verified license token — called ONLY after signature
   * verification succeeded (adr/0005: a bad signature must never write).
   */
  async writeLicenseTokenFor(
    tenantId: string,
    token: string,
    uploadedAt: Date,
  ): Promise<void> {
    return this.executor.withTenant(tenantId, (tx) =>
      upsertTenantSetting(
        tx,
        tenantId,
        ENTITLEMENT_LICENSE_KEY,
        {
          token,
          uploadedAt: uploadedAt.toISOString(),
        },
        SYSTEM_PRINCIPAL_ID,
      ),
    );
  }

  /** Fixture/teardown seam — every entitlement-owned setting row. */
  async deleteAllFor(tenantId: string): Promise<void> {
    return this.executor.withTenant(tenantId, (tx) => deleteTenantSettings(tx));
  }
}
