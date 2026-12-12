import { Inject, Injectable } from "@nestjs/common";

import type { Layout } from "@myofficehrm/studio-schemas";
import {
  parseTenantLabelOverrides,
  STUDIO_LABELS_SETTING_KEY,
  type TenantLabelOverrides,
} from "../shared/i18n/labels.js";
import {
  AuditWriter,
  type AuditEntryInput,
} from "../shared/audit/audit-writer.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import type { BusinessTx } from "../shared/db/tenant-executor.js";
import { StudioEngineService } from "../shared/studio/studio-engine.service.js";
import { StudioRepository } from "../shared/studio/studio.repository.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";

export type StudioRequestMeta = {
  ip?: string | undefined;
  userAgent?: string | undefined;
  requestId?: string | undefined;
};

@Injectable()
export class StudioLayoutService {
  constructor(
    @Inject(StudioRepository) private readonly repo: StudioRepository,
    @Inject(StudioEngineService) private readonly engine: StudioEngineService,
    @Inject(AuditWriter) private readonly auditWriter: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private async audit(
    tx: BusinessTx,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
    entry: Pick<
      AuditEntryInput,
      "action" | "entityType" | "changedFields" | "previousValues" | "newValues"
    >,
  ) {
    await this.auditWriter.append(tx, this.tenantId(), {
      ...entry,
      actorId: actor.userId,
      actorType: "user",
      ...(meta.ip === undefined ? {} : { ip: meta.ip }),
      ...(meta.userAgent === undefined ? {} : { userAgent: meta.userAgent }),
      ...(meta.requestId === undefined ? {} : { requestId: meta.requestId }),
    });
  }

  async get(actor: AuthPrincipal) {
    return this.engine.resolveLayout({ principal: actor });
  }

  async put(layout: Layout, actor: AuthPrincipal, meta: StudioRequestMeta) {
    await this.repo.withTx(async (tx) => {
      const previous = await this.repo.getTenantSetting(tx, "studio.layout");
      await this.repo.upsertTenantSetting(
        tx,
        "studio.layout",
        layout,
        actor.userId,
      );
      await this.audit(tx, actor, meta, {
        action: "studio.layout.changed",
        entityType: "tenantSetting",
        changedFields: ["studio.layout"],
        previousValues: {
          layout: typeof previous?.value === "string" ? previous.value : null,
        },
        newValues: { layout },
      });
    });
    this.engine.invalidateSetting(this.tenantId(), "studio.layout");
    return this.engine.resolveLayout({ principal: actor });
  }

  /** Tenant label overrides ride TenantSetting, never bespoke schema. The
   *  response is the parsed override map exactly as the resolver consumes it. */
  async getLabels() {
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.getTenantSetting(
        tx,
        STUDIO_LABELS_SETTING_KEY,
      );
      return { overrides: parseTenantLabelOverrides(row?.value) };
    });
  }

  async putLabels(
    overrides: TenantLabelOverrides,
    actor: AuthPrincipal,
    meta: StudioRequestMeta,
  ) {
    const clean = parseTenantLabelOverrides(overrides);
    await this.repo.withTx(async (tx) => {
      const previous = await this.repo.getTenantSetting(
        tx,
        STUDIO_LABELS_SETTING_KEY,
      );
      await this.repo.upsertTenantSetting(
        tx,
        STUDIO_LABELS_SETTING_KEY,
        clean,
        actor.userId,
      );
      await this.audit(tx, actor, meta, {
        action: "studio.labels.changed",
        entityType: "tenantSetting",
        changedFields: [STUDIO_LABELS_SETTING_KEY],
        previousValues: {
          labels: parseTenantLabelOverrides(previous?.value),
        },
        newValues: { labels: clean },
      });
    });
    this.engine.invalidateSetting(this.tenantId(), STUDIO_LABELS_SETTING_KEY);
    return { overrides: clean };
  }
}
