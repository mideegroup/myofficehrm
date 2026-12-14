import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { CryptoKey } from "jose";

import {
  findEntitlementByTenant,
  selectTenantBySlug,
  updateEntitlement,
  updateEntitlementLicense,
  type PlatformExecutor,
  type PlatformTx,
} from "@myofficehrm/db-catalog";

import type { Env } from "../../shared/config/env.schema.js";
import { EntitlementRepository } from "../../shared/entitlement/entitlement.repository.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import {
  importLicensePublicKey,
  LICENSE_VERIFICATION_KEY,
  LicenseVerificationError,
  verifyLicenseToken,
} from "../../shared/entitlement/license-token.js";
import {
  baselineSnapshot,
  snapshotFromCatalog,
  snapshotFromLicense,
  type EntitlementSnapshot,
} from "../../shared/entitlement/snapshot.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";
import {
  entitlementConflict,
  entitlementSourceMismatch,
  licenseInvalid,
  licenseTenantMismatch,
  licenseVerificationUnavailable,
} from "./errors.js";

export function canonicalTenantId(tenantId: string): string {
  return tenantId.toLowerCase();
}

/**
 * The entitlement resolver (P1-T6, spec 02 §6, adr/0005) — homed in
 * `catalog/` for the same reason the provisioner is: the SaaS source is
 * the catalog `Entitlement` row, readable only through the platform
 * executor this module owns. The business-DB half — the `TenantSetting`
 * snapshot + the stored license token — goes through `shared/`'s
 * `EntitlementRepository` (`withTenant()` — the only legal executor
 * crossing). Request-time checks never come here; they read the
 * snapshot via `shared/`'s EntitlementCheckService.
 *
 * Source by topology (D4):
 *  - `TENANT_FIXED_ID` set → self-hosted: the source is the uploaded
 *    signed license token in `TenantSetting`, verified OFFLINE by
 *    signature — no phone-home exists (absent, not stubbed-quiet).
 *    No token → the community baseline snapshot.
 *  - unset → SaaS: the catalog `Entitlement` row (`features` jsonb is
 *    already the resolved flag set — plan→feature derivation is
 *    upstream ops/vendor data, not request-path work).
 *
 * Invalidation is explicit, not lazy: the snapshot is (re)written by
 * the provisioner's `entitlement` step, by license upload, by
 * `POST /entitlement/refresh`, by `pnpm api entitlement refresh`, and
 * by `updateCatalogEntitlement` — the mutation surface future
 * ops/billing paths call so "change the row" and "refresh the
 * snapshot" stay one call (adr/0005: any new entitlement-mutating path
 * must land on a wired seam). The check path itself never re-resolves
 * (a lazy catalog read on a business request is exactly what this
 * design forbids).
 */
@Injectable()
export class EntitlementService implements OnModuleInit {
  private readonly logger = new Logger(EntitlementService.name);
  private keyPromise: Promise<CryptoKey> | undefined;

  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly platform: PlatformExecutor,
    @Inject(EntitlementRepository)
    private readonly settings: EntitlementRepository,
    @Inject(LICENSE_VERIFICATION_KEY) private readonly licenseKeyX: string,
    @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
    @Inject(PlatformAuditWriter)
    private readonly audit: PlatformAuditWriter,
  ) {}

  /**
   * Boot validation (adr/0005): a malformed verification key surfaces
   * loudly at startup instead of as the first failed upload — the
   * cached promise stays rejected so the failure mode is the canon
   * ENTITLEMENT_VERIFICATION_UNAVAILABLE, never a raw jose error.
   * Not fatal: a deployment without a verifiable key runs the
   * community baseline (never hard-fail).
   */
  async onModuleInit(): Promise<void> {
    try {
      await this.verificationKey();
    } catch (error) {
      this.logger.error(
        "license verification key could not be imported " +
          "(ENTITLEMENT_LICENSE_PUBLIC_KEY malformed?) — uploads answer " +
          "ENTITLEMENT_VERIFICATION_UNAVAILABLE; refreshes degrade to " +
          "last-good/community",
        error,
      );
    }
  }

  /** True when this deployment is self-hosted single-tenant. */
  private get fixedTenantId(): string | undefined {
    return this.config.get("TENANT_FIXED_ID", { infer: true });
  }

  /**
   * Re-resolve the entitlement source and rewrite the snapshot —
   * THE invalidation seam (adr/0005). Returns the snapshot written.
   */
  async refreshSnapshot(tenantId: string): Promise<EntitlementSnapshot> {
    const requestedTenantId = canonicalTenantId(tenantId);
    const fixedId = this.fixedTenantId;
    if (fixedId !== undefined) {
      if (requestedTenantId !== fixedId) {
        throw entitlementConflict(
          `TENANT_FIXED_ID deployment — entitlement resolves for '${fixedId}' only`,
        );
      }
      return this.resolveFromLicense(requestedTenantId);
    }
    return this.resolveFromCatalog(requestedTenantId);
  }

  /**
   * The wired SaaS mutation surface (adr/0005): change the catalog
   * `Entitlement` row AND refresh the snapshot in one call — ops/
   * billing paths call THIS, never the raw `updateEntitlement` query,
   * so "changed the source but forgot the refresh" is not a reachable
   * product-code failure. Self-hosted refuses: the token is the source.
   *
   * Transaction boundary: with no `tx` the mutation auto-commits, then
   * the refresh re-reads. A caller holding a `platform.transaction`
   * for the operation that owns this entitlement change (e.g. billing)
   * MUST pass it — the mutation joins their atomic boundary and the
   * re-read observes the row inside that tx. Never wrap this call in a
   * second platform transaction: a tx rolling back after the snapshot
   * write leaves a stale snapshot (the irreducible cross-DB straddle —
   * catalog row stays source of truth; a later refresh converges).
   */
  async updateCatalogEntitlement(
    tenantId: string,
    input: {
      features?: Record<string, boolean>;
      validUntil?: Date | null;
      planCode?: string;
    },
    tx?: PlatformTx,
  ): Promise<EntitlementSnapshot> {
    if (this.fixedTenantId !== undefined) {
      throw entitlementSourceMismatch();
    }
    if (tx !== undefined) {
      const before = await findEntitlementByTenant(tx, tenantId);
      await updateEntitlement(tx, tenantId, input);
      // The audit row joins the CALLER's tx — the entitlement change
      // and its record commit or roll back together (spec 14 §6: no
      // silent operator access).
      await this.audit.append(tx, {
        action: "entitlement.updated",
        actorType: "system_job",
        entityType: "tenant",
        entityId: tenantId,
        changedFields: Object.keys(input).filter(
          (k) => (input as Record<string, unknown>)[k] !== undefined,
        ),
        previousValues:
          before === undefined
            ? null
            : {
                features: before.features,
                planCode: before.planCode,
                validUntil: before.validUntil,
              },
        newValues: input,
      });
      // Re-read INSIDE the caller's tx — the snapshot must reflect the
      // state that will commit, not the pre-mutation committed row.
      const row = await findEntitlementByTenant(tx, tenantId);
      const snapshot = snapshotFromCatalog(row, new Date());
      await this.settings.writeSnapshotFor(tenantId, snapshot);
      return snapshot;
    }
    await this.platform.transaction(async (tx) => {
      const before = await findEntitlementByTenant(tx, tenantId);
      await updateEntitlement(tx, tenantId, input);
      await this.audit.append(tx, {
        action: "entitlement.updated",
        actorType: "system_job",
        entityType: "tenant",
        entityId: tenantId,
        changedFields: Object.keys(input).filter(
          (k) => (input as Record<string, unknown>)[k] !== undefined,
        ),
        previousValues:
          before === undefined
            ? null
            : {
                features: before.features,
                planCode: before.planCode,
                validUntil: before.validUntil,
              },
        newValues: input,
      });
    });
    return this.resolveFromCatalog(tenantId);
  }

  /** SaaS-source refresh by slug — the ops/CLI seam (catalog read here). */
  async refreshBySlug(slug: string): Promise<EntitlementSnapshot> {
    const tenant = await this.platform.run((db) =>
      selectTenantBySlug(db, slug),
    );
    if (tenant === undefined) {
      throw entitlementConflict(`no tenant resolves for slug '${slug}'`);
    }
    return this.refreshSnapshot(tenant.id);
  }

  /**
   * Self-hosted license upload (spec 12 §4: purchase → issuance →
   * upload → entitlement). Verify FIRST — a bad signature must never
   * write; only a verified token lands in `TenantSetting` and produces
   * a snapshot.
   */
  async uploadLicense(
    tenantId: string,
    token: string,
  ): Promise<EntitlementSnapshot> {
    const requestedTenantId = canonicalTenantId(tenantId);
    const fixedId = this.fixedTenantId;
    if (fixedId === undefined) throw entitlementSourceMismatch();
    if (requestedTenantId !== fixedId) {
      throw entitlementConflict(
        `TENANT_FIXED_ID deployment — the license binds tenant '${fixedId}'`,
      );
    }

    const claims = await this.verify(token, requestedTenantId);
    const snapshot = snapshotFromLicense(claims, new Date());

    await this.settings.writeLicenseTokenFor(
      requestedTenantId,
      token,
      new Date(),
    );
    await this.settings.writeSnapshotFor(requestedTenantId, snapshot);

    // Catalog bookkeeping — `licenseTokenId`/`validUntil`/`planCode` on
    // the provision-time row stay truthful for ops + audit (the snapshot
    // remains what checks read; spec 03 §2). The audit row joins the
    // same commit: a license change is exactly the operator action a
    // tenant must be able to prove happened (spec 14 §6) — and the raw
    // token itself never lands (`*token` is denylisted; only the
    // non-secret `licenseTokenId` jti is recorded).
    await this.platform.transaction(async (tx) => {
      const before = await findEntitlementByTenant(tx, requestedTenantId);
      await updateEntitlementLicense(tx, requestedTenantId, {
        licenseTokenId: claims.jti,
        planCode: claims.plan,
        validUntil:
          claims.validUntil === null ? null : new Date(claims.validUntil),
      });
      await this.audit.append(tx, {
        action: "license.uploaded",
        actorType: "system_job",
        entityType: "tenant",
        entityId: requestedTenantId,
        changedFields: ["licenseTokenId", "planCode", "validUntil"],
        previousValues:
          before === undefined
            ? null
            : {
                licenseTokenId: before.licenseTokenId,
                planCode: before.planCode,
                validUntil: before.validUntil,
              },
        newValues: {
          licenseTokenId: claims.jti,
          planCode: claims.plan,
          validUntil: claims.validUntil,
        },
      });
    });
    return snapshot;
  }

  /** SaaS resolve — catalog row → snapshot (verbatim feature map). */
  private async resolveFromCatalog(
    tenantId: string,
  ): Promise<EntitlementSnapshot> {
    const row = await this.platform.run((db) =>
      findEntitlementByTenant(db, tenantId),
    );
    const snapshot = snapshotFromCatalog(row, new Date());
    await this.settings.writeSnapshotFor(tenantId, snapshot);
    return snapshot;
  }

  /**
   * Self-hosted resolve — stored token → OFFLINE re-verify → snapshot.
   * Re-verification failure keeps the last-good snapshot (never
   * hard-fail: a tampered or key-rotated stored token cannot extend the
   * snapshot's recorded window, so keeping it is safe — adr/0005).
   */
  private async resolveFromLicense(
    tenantId: string,
  ): Promise<EntitlementSnapshot> {
    const stored = await this.settings.readLicenseTokenFor(tenantId);
    if (stored === undefined) {
      const baseline = baselineSnapshot("community", "community", new Date());
      await this.settings.writeSnapshotFor(tenantId, baseline);
      return baseline;
    }
    try {
      const claims = await this.verify(stored.token, tenantId);
      const snapshot = snapshotFromLicense(claims, new Date());
      await this.settings.writeSnapshotFor(tenantId, snapshot);
      return snapshot;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const existing = await this.settings.readSnapshotFor(tenantId);
      if (existing !== undefined) {
        this.logger.warn(
          `stored license failed re-verification — keeping last-good snapshot (${detail})`,
        );
        return existing;
      }
      // Token stored but no snapshot row (partial state) — persist the
      // community baseline so the row records what checks answer;
      // fail-closed either way, but the written row is the honest state.
      const baseline = baselineSnapshot("community", "community", new Date());
      await this.settings.writeSnapshotFor(tenantId, baseline);
      this.logger.warn(
        `stored license failed re-verification and no snapshot exists — community baseline written (${detail})`,
      );
      return baseline;
    }
  }

  /**
   * The verification key, imported once — a malformed value rejects
   * with the canon ENTITLEMENT_VERIFICATION_UNAVAILABLE (a deployment
   * misconfiguration, not a bad token), never a raw jose error.
   */
  private verificationKey(): Promise<CryptoKey> {
    this.keyPromise ??= importLicensePublicKey(this.licenseKeyX).catch(() => {
      throw licenseVerificationUnavailable();
    });
    return this.keyPromise;
  }

  /**
   * Verify a token offline — signature + issuer + claims + the `sub`
   * tenant binding (adr/0005). Throws the canon error; never writes.
   */
  private async verify(token: string, tenantId: string) {
    const key = await this.verificationKey();
    try {
      return await verifyLicenseToken(token, key, tenantId);
    } catch (error) {
      if (error instanceof LicenseVerificationError) {
        if (error.reason === "tenant-mismatch") throw licenseTenantMismatch();
        throw licenseInvalid(error.message);
      }
      throw error;
    }
  }
}
