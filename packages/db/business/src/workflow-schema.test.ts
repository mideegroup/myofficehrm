import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { config } from "./migrate/config.js";
import { connect, tx } from "./migrate/db.js";
import { dropTenantFixtures, seedTenantFixture } from "./migrate/fixtures.js";

/**
 * P5-T1 workflow-schema assertions (workflow-reporting §§2/6/19). DB-gated
 * like checks.test.ts: CI's integration lane runs them against a migrated
 * database as app_runtime; without the migration env they skip so root
 * `pnpm test` remains green on machines without Postgres.
 */
const DB =
  !!process.env.MIGRATION_DATABASE_URL &&
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.MIGRATION_ADMIN_URL;
const envIt = DB ? it : it.skip;

async function tenantTx<T>(
  client: Awaited<ReturnType<typeof connect>>,
  tenantId: string,
  fn: () => Promise<T>,
): Promise<T> {
  return tx(client, async () => {
    await client.query(
      "SELECT set_config('app.current_tenant_id', $1::text, true)",
      [tenantId],
    );
    return fn();
  });
}

async function withFixture(
  prefix: string,
  fn: (
    runtime: Awaited<ReturnType<typeof connect>>,
    tenantId: string,
  ) => Promise<void>,
): Promise<void> {
  const slug = `chk-${prefix}-${randomUUID().slice(0, 8)}`;
  const runtime = await connect(config.runtimeUrl);
  const admin = await connect(config.adminUrl);
  try {
    const fixture = await seedTenantFixture(
      runtime,
      slug,
      "Workflow Schema Check",
    );
    await fn(runtime, fixture.id);
  } finally {
    await dropTenantFixtures(admin, [slug]).catch(() => {});
    await runtime.end().catch(() => {});
    await admin.end().catch(() => {});
  }
}

describe("P5-T1 workflow definition schema", () => {
  envIt(
    "definition/version/graph invariants are enforced under app_runtime",
    async () => {
      await withFixture("wfdef", async (runtime, tenantId) => {
        const base = await tenantTx(runtime, tenantId, async () => {
          const definition = (
            await runtime.query<{ id: string }>(
              `INSERT INTO business.workflow_definitions
                 (tenant_id, key, name, type, subject_type)
               VALUES ($1, 'leave-request', 'Leave request',
                       'leave.request', 'leaveRequest')
               RETURNING id`,
              [tenantId],
            )
          ).rows[0]!;
          const v1 = (
            await runtime.query<{ id: string }>(
              `INSERT INTO business.workflow_versions
                 (tenant_id, workflow_definition_id, version, schema_version, status)
               VALUES ($1, $2, 1, 1, 'published') RETURNING id`,
              [tenantId, definition.id],
            )
          ).rows[0]!;
          const v2 = (
            await runtime.query<{ id: string }>(
              `INSERT INTO business.workflow_versions
                 (tenant_id, workflow_definition_id, version, schema_version, status)
               VALUES ($1, $2, 2, 1, 'draft') RETURNING id`,
              [tenantId, definition.id],
            )
          ).rows[0]!;
          const node = async (versionId: string, key: string, type: string) =>
            (
              await runtime.query<{ id: string }>(
                `INSERT INTO business.workflow_nodes
                   (tenant_id, workflow_version_id, key, type, schema_version)
                 VALUES ($1, $2, $3, $4, 1) RETURNING id`,
                [tenantId, versionId, key, type],
              )
            ).rows[0]!.id;
          const trigger = await node(v1.id, "trigger", "trigger");
          const complete = await node(v1.id, "complete", "complete");
          await runtime.query(
            `INSERT INTO business.workflow_transitions
               (tenant_id, workflow_version_id, from_node_id, to_node_id,
                outcome, schema_version)
             VALUES ($1, $2, $3, $4, 'always', 1)`,
            [tenantId, v1.id, trigger, complete],
          );
          const v2Node = await node(v2.id, "trigger", "trigger");
          return {
            definitionId: definition.id,
            v1: v1.id,
            v2: v2.id,
            trigger,
            complete,
            v2Node,
          };
        });
        const v1 = base.v1;

        const violate = async (
          sql: string,
          values: unknown[],
          code: string,
        ): Promise<void> => {
          await expect(
            tenantTx(runtime, tenantId, () => runtime.query(sql, values)),
          ).rejects.toMatchObject({ code });
        };

        await violate(
          `INSERT INTO business.workflow_definitions
             (tenant_id, key, name, type, subject_type)
           VALUES ($1, 'other-key', 'Other', 'leave.request', 'leaveRequest')`,
          [tenantId],
          "23505",
        );
        await violate(
          `INSERT INTO business.workflow_definitions
             (tenant_id, key, name, type, subject_type)
           VALUES ($1, 'bad-pair', 'Bad', 'leave.request', 'leave.request')`,
          [tenantId],
          "23514",
        );
        await violate(
          `INSERT INTO business.workflow_versions
             (tenant_id, workflow_definition_id, version, schema_version)
           VALUES ($1, $2, 1, 1)`,
          [tenantId, base.definitionId],
          "23505",
        );
        await violate(
          `INSERT INTO business.workflow_versions
             (tenant_id, workflow_definition_id, version, schema_version, status)
           VALUES ($1, $2, 3, 1, 'draft')`,
          [tenantId, base.definitionId],
          "23505",
        );
        await violate(
          `INSERT INTO business.workflow_versions
             (tenant_id, workflow_definition_id, version, schema_version, status)
           VALUES ($1, $2, 4, 1, 'published')`,
          [tenantId, base.definitionId],
          "23505",
        );
        await violate(
          `INSERT INTO business.workflow_nodes
             (tenant_id, workflow_version_id, key, type, schema_version)
           VALUES ($1, $2, 'trigger', 'approval', 1)`,
          [tenantId, v1],
          "23505",
        );
        await violate(
          `INSERT INTO business.workflow_nodes
             (tenant_id, workflow_version_id, key, type, schema_version)
           VALUES ($1, $2, 'bad-type', 'javascript', 1)`,
          [tenantId, v1],
          "23514",
        );
        await violate(
          `INSERT INTO business.workflow_transitions
             (tenant_id, workflow_version_id, from_node_id, to_node_id,
              outcome, schema_version)
           VALUES ($1, $2, $3, $4, 'always', 1)`,
          [tenantId, v1, base.trigger, base.complete],
          "23505",
        );
        await violate(
          `INSERT INTO business.workflow_transitions
             (tenant_id, workflow_version_id, from_node_id, to_node_id,
              outcome, schema_version)
           VALUES ($1, $2, $3, $4, 'maybe', 1)`,
          [tenantId, v1, base.trigger, base.complete],
          "23514",
        );
        await violate(
          `INSERT INTO business.workflow_transitions
             (tenant_id, workflow_version_id, from_node_id, to_node_id,
              outcome, schema_version)
           VALUES ($1, $2, $3, $4, 'always', 1)`,
          [tenantId, v1, base.v2Node, base.complete],
          "23503",
        );
        await violate(
          `DELETE FROM business.workflow_nodes
            WHERE tenant_id = $1 AND id = $2`,
          [tenantId, base.trigger],
          "23503",
        );

        // The owning-version delete cascades the whole dependent graph even
        // though endpoint references are non-owning RESTRICT edges.
        const cascade = await tenantTx(runtime, tenantId, async () => {
          const v3 = (
            await runtime.query<{ id: string }>(
              `INSERT INTO business.workflow_versions
                 (tenant_id, workflow_definition_id, version, schema_version, status)
               VALUES ($1, $2, 5, 1, 'superseded') RETURNING id`,
              [tenantId, base.definitionId],
            )
          ).rows[0]!.id;
          const a = (
            await runtime.query<{ id: string }>(
              `INSERT INTO business.workflow_nodes
                 (tenant_id, workflow_version_id, key, type, schema_version)
               VALUES ($1, $2, 'a', 'trigger', 1) RETURNING id`,
              [tenantId, v3],
            )
          ).rows[0]!.id;
          const b = (
            await runtime.query<{ id: string }>(
              `INSERT INTO business.workflow_nodes
                 (tenant_id, workflow_version_id, key, type, schema_version)
               VALUES ($1, $2, 'b', 'complete', 1) RETURNING id`,
              [tenantId, v3],
            )
          ).rows[0]!.id;
          await runtime.query(
            `INSERT INTO business.workflow_transitions
               (tenant_id, workflow_version_id, from_node_id, to_node_id,
                outcome, schema_version)
             VALUES ($1, $2, $3, $4, 'always', 1)`,
            [tenantId, v3, a, b],
          );
          await runtime.query(
            `DELETE FROM business.workflow_versions
              WHERE tenant_id = $1 AND id = $2`,
            [tenantId, v3],
          );
          const remaining = await runtime.query<{
            nodes: string;
            edges: string;
          }>(
            `SELECT
               (SELECT count(*) FROM business.workflow_nodes
                 WHERE tenant_id = $1 AND workflow_version_id = $2)::text AS nodes,
               (SELECT count(*) FROM business.workflow_transitions
                 WHERE tenant_id = $1 AND workflow_version_id = $2)::text AS edges`,
            [tenantId, v3],
          );
          return remaining.rows[0]!;
        });
        expect(cascade).toEqual({ nodes: "0", edges: "0" });
      });
    },
  );

  envIt(
    "legacy runtime writes keep working while additive status/context/SLA constraints hold",
    async () => {
      await withFixture("wfrun", async (runtime, tenantId) => {
        const base = await tenantTx(runtime, tenantId, async () => {
          const instance = (
            await runtime.query<{
              id: string;
              workflow_version_id: string | null;
              current_node_id: string | null;
              context: Record<string, unknown>;
            }>(
              `INSERT INTO business.workflow_instances
                 (tenant_id, type, workflow_definition_id, subject_type,
                  subject_id, requested_by, created_by)
               VALUES ($1, 'leave.request', NULL, 'leaveRequest',
                       gen_random_uuid(), NULL, NULL)
               RETURNING id, workflow_version_id, current_node_id, context`,
              [tenantId],
            )
          ).rows[0]!;
          const task = (
            await runtime.query<{
              id: string;
              workflow_node_id: string | null;
              title: string | null;
              reminder_due_at: Date | null;
              completed_at: Date | null;
            }>(
              `INSERT INTO business.workflow_tasks
                 (tenant_id, workflow_instance_id, sequence, kind,
                  assignee_employee_id, created_by)
               VALUES ($1, $2, 1, 'approval', NULL, NULL)
               RETURNING id, workflow_node_id, title, reminder_due_at, completed_at`,
              [tenantId, instance.id],
            )
          ).rows[0]!;
          return { instance, task };
        });

        expect(base.instance.workflow_version_id).toBeNull();
        expect(base.instance.current_node_id).toBeNull();
        expect(base.instance.context).toEqual({});
        expect(base.task.workflow_node_id).toBeNull();
        expect(base.task.title).toBeNull();
        expect(base.task.reminder_due_at).toBeNull();
        expect(base.task.completed_at).toBeNull();

        await tenantTx(runtime, tenantId, async () => {
          await runtime.query(
            `UPDATE business.workflow_instances
                SET status = 'completed', completed_at = now()
              WHERE tenant_id = $1 AND id = $2`,
            [tenantId, base.instance.id],
          );
          await runtime.query(
            `INSERT INTO business.workflow_tasks
               (tenant_id, workflow_instance_id, sequence, kind, status,
                title, instructions, due_at, reminder_due_at, timeout_due_at,
                escalation_target, completed_at)
             VALUES ($1, $2, 2, 'create-task', 'completed', 'Compat task',
                     'Finish the compat probe', now() + interval '1 day',
                     now() + interval '1 hour', now() + interval '2 hours',
                     'delegation', now())`,
            [tenantId, base.instance.id],
          );
        });

        const violate = async (
          sql: string,
          values: unknown[],
          code: string,
        ): Promise<void> => {
          await expect(
            tenantTx(runtime, tenantId, () => runtime.query(sql, values)),
          ).rejects.toMatchObject({ code });
        };

        await violate(
          `INSERT INTO business.workflow_instances
             (tenant_id, type, subject_type, subject_id, context)
           VALUES ($1, 'leave.request', 'leaveRequest', gen_random_uuid(),
                   jsonb_build_object('pad', repeat('x', 33000)))`,
          [tenantId],
          "23514",
        );
        await violate(
          `INSERT INTO business.workflow_instances
             (tenant_id, type, subject_type, subject_id, status)
           VALUES ($1, 'leave.request', 'leaveRequest', gen_random_uuid(),
                   'completed')`,
          [tenantId],
          "23514",
        );
        await violate(
          `INSERT INTO business.workflow_tasks
             (tenant_id, workflow_instance_id, sequence, kind, status)
           VALUES ($1, $2, 3, 'create-task', 'completed')`,
          [tenantId, base.instance.id],
          "23514",
        );
        await violate(
          `INSERT INTO business.workflow_tasks
             (tenant_id, workflow_instance_id, sequence, kind,
              escalation_target)
           VALUES ($1, $2, 4, 'approval', 'manager')`,
          [tenantId, base.instance.id],
          "23514",
        );
      });
    },
  );
});
