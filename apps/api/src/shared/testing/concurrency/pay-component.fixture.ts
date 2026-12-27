import { randomUUID } from "node:crypto";

import {
  serializeMoney,
  type MoneyDto,
  type RowversionedView,
} from "@myofficehrm/contracts";
import {
  business,
  connectErasure,
  findUserById,
  listAuditLogs,
  resolveErasureDsn,
  updateGuarded,
} from "@myofficehrm/db-business";
import { toCurrencyCode } from "@myofficehrm/types";
import { Inject, Injectable, Module, type OnModuleInit } from "@nestjs/common";
import { asc, eq } from "drizzle-orm";
import { bigint, date, text, timestamp, uuid } from "drizzle-orm/pg-core";

import { AuditWriter } from "../../audit/audit-writer.js";
import type { AuthPrincipal } from "../../auth/principal.js";
import {
  RecordRejectedError,
  type RecordContext,
  type RecordTypeDefinition,
} from "../../concurrency/contract/index.js";
import {
  businessTxOf,
  toRecordActor,
  withRecordTransaction,
} from "../../concurrency/in-repo.js";
import { RecordLockService } from "../../concurrency/record-lock.service.js";
import { RecordSaveService } from "../../concurrency/record-save.service.js";
import { RecordTypeRegistry } from "../../concurrency/record-type.registry.js";
import {
  TENANT_EXECUTOR,
  type BusinessTx,
  type TenantExecutor,
} from "../../db/tenant-executor.js";
import { SharedModule } from "../../shared.module.js";
import { TenantContext } from "../../tenancy/tenant-context.js";

/**
 * A payroll-shaped record type, for tests only: money, linked fields, a
 * child row, a restricted field, an approve action and an edit lock. It stands in for a
 * future module and proves that one registers from its own code alone —
 * nothing in `shared/concurrency` knows it exists. It is not a payroll
 * feature, and its two tables exist only while its spec runs.
 */

const components = business.table("spec_pay_components", {
  tenantId: uuid("tenant_id").notNull(),
  id: uuid("id").notNull().defaultRandom(),
  name: text("name").notNull(),
  status: text("status").notNull().default("draft"),
  amountMinor: bigint("amount_minor", { mode: "bigint" }).notNull(),
  currencyCode: text("currency_code").notNull(),
  payFrequency: text("pay_frequency").notNull(),
  effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
  internalNote: text("internal_note"),
  rowversion: bigint("rowversion", { mode: "number" }).notNull().default(1),
  updatedBy: uuid("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

const rates = business.table("spec_pay_component_rates", {
  tenantId: uuid("tenant_id").notNull(),
  id: uuid("id").notNull().defaultRandom(),
  componentId: uuid("component_id").notNull(),
  label: text("label").notNull(),
});

const isolation = (table: string) => `
  ALTER TABLE business.${table} ENABLE ROW LEVEL SECURITY;
  ALTER TABLE business.${table} FORCE ROW LEVEL SECURITY;
  CREATE POLICY ${table}_tenant_isolation ON business.${table}
    FOR ALL TO PUBLIC
    USING (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid)
    WITH CHECK (tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid);
  GRANT SELECT, INSERT, UPDATE, DELETE ON business.${table} TO app_runtime;`;

const DROP = `
  DROP TABLE IF EXISTS business.spec_pay_component_rates;
  DROP TABLE IF EXISTS business.spec_pay_components;`;

const CREATE = `${DROP}
  CREATE TABLE business.spec_pay_components (
    tenant_id      uuid NOT NULL,
    id             uuid NOT NULL DEFAULT gen_random_uuid(),
    name           text NOT NULL,
    status         text NOT NULL DEFAULT 'draft',
    amount_minor   bigint NOT NULL,
    currency_code  text NOT NULL,
    pay_frequency  text NOT NULL,
    effective_from date NOT NULL,
    internal_note  text,
    rowversion     bigint NOT NULL DEFAULT 1,
    updated_by     uuid,
    updated_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, updated_by) REFERENCES business.users (tenant_id, id)
  );
  CREATE TABLE business.spec_pay_component_rates (
    tenant_id    uuid NOT NULL,
    id           uuid NOT NULL DEFAULT gen_random_uuid(),
    component_id uuid NOT NULL,
    label        text NOT NULL,
    PRIMARY KEY (tenant_id, id),
    FOREIGN KEY (tenant_id, component_id)
      REFERENCES business.spec_pay_components (tenant_id, id)
  );
  ${isolation("spec_pay_components")}
  ${isolation("spec_pay_component_rates")}`;

/** DDL runs as the migration role, exactly like a real migration; the
 *  tests themselves run as `app_runtime`. */
async function runAsOwner(sql: string): Promise<void> {
  const client = await connectErasure(resolveErasureDsn());
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}
export const createPayComponentTables = () => runAsOwner(CREATE);
export const dropPayComponentTables = () => runAsOwner(DROP);

export const PAY_COMPONENT_READ = "pay-component:read";
export const PAY_COMPONENT_WRITE = "pay-component:write";
export const PAY_COMPONENT_APPROVE = "pay-component:approve";
export const PAY_COMPONENT_NOTE_READ = "pay-component-note:read";

type PayComponentRow = typeof components.$inferSelect;

export interface PayComponent extends RowversionedView {
  id: string;
  name: string;
  status: string;
  amount: MoneyDto;
  payFrequency: string;
  effectiveFrom: string;
  rates: { id: string; label: string }[];
  /** Restricted: absent without `pay-component-note:read`, audited with. */
  internalNote?: string | null;
}

export interface PayComponentPatch {
  name?: string;
  payFrequency?: string;
  internalNote?: string;
  /** Replaces the child row's label. */
  rateLabel?: string;
}

const notFound = () =>
  new RecordRejectedError({
    status: 404,
    code: "NOT_FOUND",
    message: "Pay component not found",
  });

@Injectable()
export class PayComponentService implements OnModuleInit {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly tenant: TenantContext,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(RecordTypeRegistry) private readonly types: RecordTypeRegistry,
    @Inject(RecordSaveService) private readonly records: RecordSaveService,
    @Inject(RecordLockService) private readonly locks: RecordLockService,
  ) {}

  readonly record: RecordTypeDefinition<PayComponentRow, PayComponent> = {
    recordType: "payroll.pay-component",
    errorPrefix: "PAY_COMPONENT",
    lockable: true,
    findForUpdate: async ({ transaction }, id) => {
      const [row] = await businessTxOf(transaction)
        .select()
        .from(components)
        .where(eq(components.id, id))
        .for("update");
      return row;
    },
    notFound,
    authorizeEdit: ({ actor }) => {
      if (!actor.hasPermission(PAY_COMPONENT_WRITE)) throw notFound();
    },
    canRead: ({ actor }) => actor.hasPermission(PAY_COMPONENT_READ),
    read: (context, row) => this.project(context, row),
  };

  onModuleInit(): void {
    this.types.register(this.record);
  }

  async create(): Promise<string> {
    const { tenantId } = this.tenant.require();
    return this.withTx(async (tx) => {
      const id = randomUUID();
      await tx.insert(components).values({
        tenantId,
        id,
        name: "Transport",
        amountMinor: 250_000n,
        currencyCode: "USD",
        payFrequency: "monthly",
        effectiveFrom: "2026-01-01",
        internalNote: "Agreed with the works council",
      });
      await tx
        .insert(rates)
        .values({ tenantId, componentId: id, label: "Standard" });
      return id;
    });
  }

  update(
    id: string,
    { rateLabel, ...patch }: PayComponentPatch,
    expectedRowversion: number | undefined,
    principal: AuthPrincipal,
  ): Promise<PayComponent> {
    return this.records.save(this.record, {
      recordId: id,
      expectedRowversion,
      actor: toRecordActor(principal),
      validate: (_context, row) => this.assertDraft(row),
      write: async (context) => {
        const tx = businessTxOf(context.transaction);
        if (rateLabel !== undefined) {
          await tx
            .update(rates)
            .set({ label: rateLabel })
            .where(eq(rates.componentId, id));
        }
        return this.project(
          context,
          await this.store(context, id, patch, expectedRowversion),
        );
      },
    });
  }

  /** A no-merge action with its own permission. */
  approve(
    id: string,
    expectedRowversion: number | undefined,
    principal: AuthPrincipal,
  ): Promise<PayComponent> {
    return this.records.save(this.record, {
      recordId: id,
      expectedRowversion,
      actor: toRecordActor(principal),
      authorize: ({ actor }) => {
        if (!actor.hasPermission(PAY_COMPONENT_APPROVE)) {
          throw new RecordRejectedError({
            status: 403,
            code: "PERMISSION_DENIED",
            message: "Missing required permission",
          });
        }
      },
      validate: (_context, row) => this.assertDraft(row),
      write: async (context) =>
        this.project(
          context,
          await this.store(
            context,
            id,
            { status: "approved" },
            expectedRowversion,
          ),
        ),
    });
  }

  /** Deletes the record and, in the same transaction, its lock. */
  remove(id: string): Promise<void> {
    return this.withTx(async (tx) => {
      await tx.delete(rates).where(eq(rates.componentId, id));
      await tx.delete(components).where(eq(components.id, id));
      await withRecordTransaction(tx, (transaction) =>
        this.locks.removeLock(transaction, this.record.recordType, id),
      );
    });
  }

  /** The normal GET. */
  read(id: string, principal: AuthPrincipal): Promise<PayComponent> {
    return this.withTx(async (tx) => {
      const [row] = await tx
        .select()
        .from(components)
        .where(eq(components.id, id));
      if (row === undefined) throw notFound();
      return this.projectIn(
        tx,
        row,
        principal.permissions.has(PAY_COMPONENT_NOTE_READ),
        principal.userId,
      );
    });
  }

  /** Both tables as stored, for "nothing was written" assertions. */
  stored(id: string): Promise<unknown> {
    return this.withTx(async (tx) => [
      await tx.select().from(components).where(eq(components.id, id)),
      await tx.select().from(rates).where(eq(rates.componentId, id)),
    ]);
  }

  noteReadAudits(id: string): Promise<number> {
    return this.withTx(
      async (tx) =>
        (await listAuditLogs(tx)).filter(
          (entry) =>
            entry.action === "pay-component.note.read" && entry.entityId === id,
        ).length,
    );
  }

  private withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenant.require().tenantId, fn);
  }

  private assertDraft(row: PayComponentRow): void {
    if (row.status !== "draft") {
      throw new RecordRejectedError({
        status: 409,
        code: "PAY_COMPONENT_INVALID_STATE",
        message: `Pay component is ${row.status}`,
      });
    }
  }

  private async store(
    { transaction, actor }: RecordContext,
    id: string,
    values: Partial<Pick<PayComponentRow, "name" | "status">> &
      Omit<PayComponentPatch, "rateLabel">,
    expectedRowversion: number | undefined,
  ): Promise<PayComponentRow> {
    const saved = await updateGuarded(
      businessTxOf(transaction),
      components,
      id,
      values,
      { actorId: actor.userId, expectedRowversion },
    );
    if (saved.outcome !== "updated") throw notFound();
    return saved.row;
  }

  private project(
    { transaction, actor }: RecordContext,
    row: PayComponentRow,
  ): Promise<PayComponent> {
    return this.projectIn(
      businessTxOf(transaction),
      row,
      actor.hasPermission(PAY_COMPONENT_NOTE_READ),
      actor.userId,
    );
  }

  private async projectIn(
    tx: BusinessTx,
    row: PayComponentRow,
    withNote: boolean,
    readerId: string,
  ): Promise<PayComponent> {
    if (withNote) {
      await this.audit.append(tx, this.tenant.require().tenantId, {
        action: "pay-component.note.read",
        actorType: "user",
        actorId: readerId,
        entityType: "payComponent",
        entityId: row.id,
      });
    }
    const writer =
      row.updatedBy === null
        ? undefined
        : await findUserById(tx, row.updatedBy);
    return {
      id: row.id,
      rowversion: row.rowversion,
      updatedBy:
        writer === undefined
          ? null
          : { id: writer.id, name: writer.displayName },
      name: row.name,
      status: row.status,
      amount: serializeMoney({
        amountMinor: row.amountMinor,
        currencyCode: toCurrencyCode(row.currencyCode),
      }),
      payFrequency: row.payFrequency,
      effectiveFrom: row.effectiveFrom,
      rates: await tx
        .select({ id: rates.id, label: rates.label })
        .from(rates)
        .where(eq(rates.componentId, row.id))
        .orderBy(asc(rates.label)),
      ...(withNote ? { internalNote: row.internalNote } : {}),
    };
  }
}

@Module({
  imports: [SharedModule],
  providers: [PayComponentService],
  exports: [PayComponentService],
})
export class PayComponentModule {}
