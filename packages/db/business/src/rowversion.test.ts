import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import pg from "pg";
import { describe, expect, it } from "vitest";

import { upsertConsistencyFinding } from "./consistency-queries.js";
import { markLifecycleEventApplied } from "./employee-queries.js";
import { createTenantExecutor, type TenantExecutor } from "./executor.js";
import { updateLeavePolicyEffectiveTo } from "./leave-queries.js";
import { config } from "./migrate/config.js";
import { connect } from "./migrate/db.js";
import { dropTenantFixtures, seedTenantFixture } from "./migrate/fixtures.js";
import { updateGuarded } from "./precondition.js";
import { upsertTenantSetting } from "./queries.js";
import {
  compensationRecords,
  consistencyFindings,
  employees,
  lifecycleEvents,
  leavePolicies,
  leaveTypes,
  tenantSettings,
} from "./schema.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import { closeCompensationWindow } from "./sensitive-queries.js";

/**
 * §10.1 regression lane — DB-gated because the critical assertion is the
 * production runtime role's privilege shape, not SQL string construction:
 * the three history-table seams must UPDATE their business column AND the
 * concurrency token through narrow column grants, never a table-level grant.
 */
const DB =
  !!process.env.MIGRATION_DATABASE_URL &&
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.MIGRATION_ADMIN_URL;
const envIt = DB ? it : it.skip;

async function withRuntimeFixture(
  prefix: string,
  fn: (executor: TenantExecutor, tenantId: string) => Promise<void>,
): Promise<void> {
  const slug = `chk-rowversion-${prefix}-${randomUUID().slice(0, 8)}`;
  const runtime = await connect(config.runtimeUrl);
  const admin = await connect(config.adminUrl);
  const pool = new pg.Pool({ connectionString: config.runtimeUrl });
  const executor = createTenantExecutor(pool);
  try {
    const fixture = await seedTenantFixture(
      runtime,
      slug,
      "Rowversion Regression",
    );
    await fn(executor, fixture.id);
  } finally {
    await dropTenantFixtures(admin, [slug]).catch(() => {});
    await pool.end().catch(() => {});
    await runtime.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}

describe("rowversion write-path contract", () => {
  envIt(
    "narrow-grant history seams update as app_runtime and increment the token",
    async () => {
      await withRuntimeFixture("grants", async (executor, tenantId) => {
        await executor.withTenant(tenantId, async (tx) => {
          const [employee] = await tx
            .insert(employees)
            .values({
              tenantId,
              firstName: "Rowversion",
              lastName: "Probe",
            })
            .returning();
          expect(employee).toBeDefined();

          const [event] = await tx
            .insert(lifecycleEvents)
            .values({
              tenantId,
              employeeId: employee!.id,
              type: "transfer",
              effectiveDate: "2026-01-05",
            })
            .returning();
          expect(event!.rowversion).toBe(1);
          await markLifecycleEventApplied(tx, event!.id, new Date());
          const eventAfter = await tx
            .select()
            .from(lifecycleEvents)
            .where(eq(lifecycleEvents.id, event!.id));
          expect(eventAfter[0]?.appliedAt).not.toBeNull();
          expect(eventAfter[0]?.rowversion).toBe(2);

          const [compensation] = await tx
            .insert(compensationRecords)
            .values({
              tenantId,
              employeeId: employee!.id,
              effectiveFrom: "2026-01-01",
              amountMinor: 1000n,
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "hire",
            })
            .returning();
          expect(compensation!.rowversion).toBe(1);
          await closeCompensationWindow(tx, compensation!.id, "2026-02-01");
          const compensationAfter = await tx
            .select()
            .from(compensationRecords)
            .where(eq(compensationRecords.id, compensation!.id));
          expect(compensationAfter[0]?.effectiveTo).toBe("2026-02-01");
          expect(compensationAfter[0]?.rowversion).toBe(2);

          const [leaveType] = await tx
            .insert(leaveTypes)
            .values({ tenantId, code: "RV", name: "Rowversion Probe" })
            .returning();
          const [policy] = await tx
            .insert(leavePolicies)
            .values({
              tenantId,
              leaveTypeId: leaveType!.id,
              name: "Rowversion probe policy",
              effectiveFrom: "2026-01-01",
            })
            .returning();
          expect(policy!.rowversion).toBe(1);
          const closed = await updateLeavePolicyEffectiveTo(
            tx,
            policy!.id,
            "2026-02-01",
          );
          expect(closed?.effectiveTo).toBe("2026-02-01");
          expect(closed?.rowversion).toBe(2);
        });
      });
    },
  );

  envIt(
    "updateGuarded bumps, stamps and settles on a standard table, and cannot rewrite a history table",
    async () => {
      await withRuntimeFixture("guarded", async (executor, tenantId) => {
        const id = await executor.withTenant(tenantId, async (tx) => {
          const [row] = await tx
            .insert(employees)
            .values({ tenantId, firstName: "Guarded", lastName: "Probe" })
            .returning();
          const write = { actorId: SYSTEM_PRINCIPAL_ID, expectedRowversion: 1 };

          const saved = await updateGuarded(
            tx,
            employees,
            row!.id,
            { firstName: "Saved", lastName: undefined },
            write,
          );
          expect(saved).toMatchObject({
            outcome: "updated",
            row: {
              firstName: "Saved",
              lastName: "Probe",
              rowversion: 2,
              updatedBy: SYSTEM_PRINCIPAL_ID,
            },
          });

          expect(
            await updateGuarded(tx, employees, row!.id, {}, write),
          ).toMatchObject({
            outcome: "conflict",
            current: { firstName: "Saved", rowversion: 2 },
          });
          expect(
            await updateGuarded(tx, employees, randomUUID(), {}, write),
          ).toEqual({ outcome: "notFound" });

          /* No values, no expectation — still a bump (a child row moved). */
          expect(
            await updateGuarded(
              tx,
              employees,
              row!.id,
              {},
              { actorId: SYSTEM_PRINCIPAL_ID },
            ),
          ).toMatchObject({ outcome: "updated", row: { rowversion: 3 } });
          return row!.id;
        });

        await expect(
          executor.withTenant(tenantId, async (tx) => {
            const [record] = await tx
              .insert(compensationRecords)
              .values({
                tenantId,
                employeeId: id,
                effectiveFrom: "2026-01-01",
                amountMinor: 1000n,
                currencyCode: "LKR",
                payFrequency: "monthly",
                reason: "hire",
              })
              .returning();
            await updateGuarded(
              tx,
              compensationRecords,
              record!.id,
              { amountMinor: 2000n },
              { actorId: SYSTEM_PRINCIPAL_ID },
            );
          }),
        ).rejects.toMatchObject({ cause: { code: "42501" } });
      });
    },
  );

  envIt(
    "upsert conflict branches increment the token on existing keys",
    async () => {
      await withRuntimeFixture("upserts", async (executor, tenantId) => {
        await executor.withTenant(tenantId, async (tx) => {
          await upsertTenantSetting(tx, tenantId, "test.layout", {
            version: 1,
          });
          let setting = await tx
            .select()
            .from(tenantSettings)
            .where(eq(tenantSettings.key, "test.layout"));
          expect(setting[0]?.rowversion).toBe(1);

          await upsertTenantSetting(tx, tenantId, "test.layout", {
            version: 2,
          });
          setting = await tx
            .select()
            .from(tenantSettings)
            .where(eq(tenantSettings.key, "test.layout"));
          expect(setting[0]?.value).toEqual({ version: 2 });
          expect(setting[0]?.rowversion).toBe(2);

          const finding = {
            kind: "rowversion.probe",
            severity: "warning" as const,
            fingerprint: "rowversion-probe",
            detail: { pass: 1 },
          };
          await upsertConsistencyFinding(tx, tenantId, finding);
          let rows = await tx
            .select()
            .from(consistencyFindings)
            .where(eq(consistencyFindings.fingerprint, finding.fingerprint));
          expect(rows[0]?.rowversion).toBe(1);

          await upsertConsistencyFinding(tx, tenantId, {
            ...finding,
            detail: { pass: 2 },
          });
          rows = await tx
            .select()
            .from(consistencyFindings)
            .where(eq(consistencyFindings.fingerprint, finding.fingerprint));
          expect(rows[0]?.detail).toEqual({ pass: 2 });
          expect(rows[0]?.rowversion).toBe(2);
        });
      });
    },
  );
});
