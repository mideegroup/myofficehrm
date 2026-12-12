import type pg from "pg";

import {
  ERASURE_BUSINESS_ENTRIES,
  ERASURE_CATALOG_ENTRIES,
  ERASURE_MANIFEST,
  type ErasureSubjectRule,
} from "./erasure-manifest.js";
import { SUBJECT_TYPE_LEAVE_REQUEST } from "./leave-queries.js";
import { SEED_PLACEHOLDER_PASSWORD_HASH, SYSTEM_PRINCIPAL_ID } from "./seed.js";
import { optional, required } from "./migrate/config.js";
import { connect, tx } from "./migrate/db.js";

/**
 * The erasure engine (adr/0007 cond 12, `03` §11, `14` §5 — P2-T14):
 * the OWNER-TIER counterpart of `purgeEmployeeData`/
 * `dropTenantFixtures`, driven by the same `ERASURE_MANIFEST` ordering.
 * `app_runtime` cannot execute erasure — it holds no DELETE on the
 * append-only set (`audit_logs`/`lifecycle_events`/
 * `compensation_records`), and that grant posture exists precisely so
 * runtime can't rewrite history. Erasure is the migration-tier/owner
 * act the grant discipline exists to bound: this module opens the
 * `MIGRATION_DATABASE_URL` (or an explicit `ERASURE_DATABASE_URL`/
 * `--dsn`) connection, pins `app.current_tenant_id` (RLS + FORCE apply
 * to the owner too) AND filters `tenant_id` explicitly — belt and
 * suspenders, never pg_dump, never whole-DB anything (`03` §11).
 *
 * What stays api-side (`apps/api/src/erase.ts` orchestrates): the
 * artifact write (fs), file BYTES via the storage provider, the `dek1.`
 * field decrypt for export + `TenantDekService.shred` for tenant
 * erasure, and the `PlatformAuditLog` rows. This module returns
 * rows/refs/counts — never bytes, never key material.
 */

/** A `file_objects` row ref — the row delete returns these for the
 *  storage-provider byte delete (bytes are not rows). */
export interface ErasureFileRef {
  id: string;
  bucket: string;
  storageKey: string;
  originalName: string;
}

export interface ErasureTenant {
  id: string;
  slug: string;
  name: string;
  status: string;
  deletedAt: string | null;
}

/** Resolved erasure target: the subject's employee row + linked user. */
export interface ErasureSubject {
  employeeId: string;
  /** `employees.user_id` — the account rows this subject owns. */
  userId: string | null;
  /** `users.normalized_email` — the identity_stub lookup key. */
  userEmail: string | null;
}

export interface ErasureTableRows {
  /** `business.<table>` → raw rows (`dek1.` fields still sealed — the
   *  api layer decrypts through TenantDekService). */
  business: Record<string, Record<string, unknown>[]>;
  catalog: Record<string, Record<string, unknown>[]>;
}

export interface ErasureResult {
  /** `schema.table` → rows deleted. */
  deleted: Record<string, number>;
  /** `schema.table` → rows intentionally left (leave-append-only). */
  retained: Record<string, number>;
  /** File refs whose rows died — bytes are the api layer's job. */
  fileRefs: ErasureFileRef[];
  notes: string[];
}

/**
 * The migration-tier DSN for erasure: `--dsn` > `ERASURE_DATABASE_URL`
 * > `MIGRATION_DATABASE_URL` — the same env-only posture as the migrate
 * runner (never a config file, never in the api's standing env;
 * adr/0007 cond 3 holds — runtime never gains these credentials).
 */
export function resolveErasureDsn(flagDsn?: string): string {
  return (
    flagDsn ??
    optional("ERASURE_DATABASE_URL") ??
    required("MIGRATION_DATABASE_URL")
  );
}

/** Open the owner-tier connection — one client per erasure run. */
export async function connectErasure(dsn: string): Promise<pg.Client> {
  return connect(dsn);
}

/**
 * Tenant resolution for the erasure surface. The directory port hides
 * tombstoned rows; `erase tenant` resolves `status='deleting'`
 * tombstones too (`includeDeleting`) so a run that died between the
 * row delete and the DEK shred can be re-driven — every step is
 * idempotent by construction.
 */
export async function findTenantForErasure(
  client: pg.Client,
  slug: string,
  opts: { includeDeleting?: boolean; id?: string } = {},
): Promise<ErasureTenant | undefined> {
  if (opts.id !== undefined) {
    const rows = await client.query<ErasureTenant>(
      `SELECT id, slug, name, status,
              deleted_at::text AS "deletedAt"
         FROM catalog.tenants WHERE id = $1`,
      [opts.id],
    );
    return rows.rows[0];
  }
  const rows = await client.query<ErasureTenant>(
    `SELECT id, slug, name, status,
            deleted_at::text AS "deletedAt"
       FROM catalog.tenants
      WHERE slug = $1 ${opts.includeDeleting ? "" : "AND deleted_at IS NULL"}`,
    [slug],
  );
  // A tombstone releases its slug (partial unique) — a replacement can
  // claim it, leaving slug + includeDeleting matching BOTH rows.
  // Slug-only resolution is ambiguous there: refusing beats guessing
  // which tenant the operator meant to destroy.
  if (rows.rows.length > 1) {
    throw new Error(
      `erase: slug '${slug}' is ambiguous — ${rows.rows.length} tenants ` +
        `share it (a tombstone released the slug for reuse). Re-run ` +
        `with --id to bind one: ` +
        rows.rows.map((r) => `${r.id} (${r.status})`).join(", "),
    );
  }
  return rows.rows[0];
}

/** The migration ledger's newest applied name — the export's schema
 *  version stamp (`14` §5 manifest "with versions"). */
export async function latestMigrationName(
  client: pg.Client,
): Promise<string | null> {
  const rows = await client.query<{ name: string }>(
    `SELECT name FROM catalog.schema_migrations ORDER BY name DESC LIMIT 1`,
  );
  return rows.rows[0]?.name ?? null;
}

/** Pin `app.current_tenant_id` inside the open transaction — FORCE
 *  RLS applies to the owner role too; every statement also carries an
 *  explicit tenant_id predicate as belt-and-suspenders. */
async function pinTenant(client: pg.Client, tenantId: string): Promise<void> {
  await client.query(
    "SELECT set_config('app.current_tenant_id', $1::text, true)",
    [tenantId],
  );
}

/** `ORDER BY` for deterministic export: PK second column (id/key). */
const EXPORT_ORDER = "ORDER BY 1, 2";

/**
 * A rule's subject predicate → `{ where, params }` with `$1` bound to
 * tenant_id. Kinds that reach BOTH identity axes take the whole
 * resolved subject; missing ids bind NULL (never matches — a deleted
 * employee with no linked user simply has no user-side rows).
 */
function subjectPredicate(
  rule: ErasureSubjectRule,
  subject: ErasureSubject,
): { where: string; params: unknown[] } {
  const scopeId =
    rule.scope === "employee" ? subject.employeeId : subject.userId;
  switch (rule.via.kind) {
    case "column":
      return {
        where: `tenant_id = $1 AND ${rule.via.column} = $2`,
        params: [scopeId],
      };
    case "self":
      return { where: `tenant_id = $1 AND id = $2`, params: [scopeId] };
    case "employment_ids":
      return {
        where: `tenant_id = $1 AND employment_id IN (
          SELECT id FROM business.employments
           WHERE tenant_id = $1 AND employee_id = $2)`,
        params: [subject.employeeId],
      };
    case "delegation_pair":
      return {
        where: `tenant_id = $1 AND (delegator_id = $2 OR delegate_id = $2)`,
        params: [subject.employeeId],
      };
    case "payload_employee":
      return {
        where: `tenant_id = $1 AND payload ->> 'employeeId' = $2`,
        params: [subject.employeeId],
      };
    case "audit_subject":
      return {
        where: `tenant_id = $1 AND (actor_id = $2 OR entity_id = $2
          OR entity_id = $3)`,
        params: [subject.userId, subject.employeeId],
      };
    case "subject_file_refs":
      // Resolved through collectSubjectFileRefs — the id list the
      // caller already holds; never a live predicate.
      throw new Error("subject_file_refs has no row predicate");
    case "leave_request_subject":
      // Resolved through collectSubjectWorkflowInstanceIds — the
      // bound instance ids are collected before the subject's
      // leave_requests die (the RESTRICT child-FK only unblocks
      // after the request rows are gone, so a live predicate would
      // find nothing at delete time).
      throw new Error("leave_request_subject has no row predicate");
    case "identity_stub":
      return {
        where: `tenant_id = $1 AND (user_id = $2 OR normalized_email = $3)`,
        params: [subject.userId, subject.userEmail],
      };
  }
}

/** True when the rule can evaluate for this subject — a `user`-scope
 *  rule skips silently when the employee has no linked account. */
function ruleApplies(
  rule: ErasureSubjectRule,
  subject: ErasureSubject,
): boolean {
  if (rule.via.kind === "subject_file_refs") return true;
  if (rule.via.kind === "leave_request_subject") {
    return subject.employeeId !== null;
  }
  if (rule.via.kind === "audit_subject") return true;
  if (rule.via.kind === "identity_stub") {
    return subject.userId !== null || subject.userEmail !== null;
  }
  if (rule.scope === "user" && rule.via.kind === "self") return true; // self-guard at delete time
  return (
    (rule.scope === "employee" ? subject.employeeId : subject.userId) !== null
  );
}

/** The subject's own file objects — collected BEFORE the referencing
 *  rows die: `employee_documents.file_object_id` +
 *  `employee_qualifications.attachment_file_object_id` +
 *  `leave_requests.attachment_file_object_id` + the file/image values
 *  inside `employees.custom_fields` (config-engine §4.3 — RESTRICT /
 *  value-ref alike, the refs must be held by value, never re-derived
 *  mid-walk). The JSONB arm joins the atom definition by key so only
 *  file/image-typed values count — a text value that happens to be
 *  UUID-shaped never becomes a file ownership claim. */
async function collectSubjectFileRefs(
  client: pg.Client,
  tenantId: string,
  employeeId: string,
): Promise<ErasureFileRef[]> {
  const rows = await client.query<ErasureFileRef>(
    `SELECT f.id, f.bucket, f.storage_key AS "storageKey",
            f.original_name AS "originalName"
       FROM business.file_objects f
      WHERE f.tenant_id = $1
        AND (f.id IN (SELECT file_object_id FROM business.employee_documents
                       WHERE tenant_id = $1 AND employee_id = $2)
          OR f.id IN (SELECT attachment_file_object_id
                        FROM business.employee_qualifications
                       WHERE tenant_id = $1 AND employee_id = $2
                         AND attachment_file_object_id IS NOT NULL)
          OR f.id IN (SELECT attachment_file_object_id
                        FROM business.leave_requests
                       WHERE tenant_id = $1 AND employee_id = $2
                         AND attachment_file_object_id IS NOT NULL)
          OR f.id IN (SELECT (j.value #>> '{}')::uuid
                        FROM business.employees e
                       CROSS JOIN LATERAL jsonb_each(e.custom_fields) j
                       JOIN business.custom_field_definitions c
                         ON c.tenant_id = e.tenant_id
                        AND c.target = 'employee'
                        AND c.key = j.key
                       WHERE e.tenant_id = $1
                         AND e.id = $2
                         AND c.type IN ('file', 'image')
                         AND jsonb_typeof(j.value) = 'string'
                         AND (j.value #>> '{}') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))`,
    [tenantId, employeeId],
  );
  return rows.rows;
}

/** The workflow instances bound to the subject's leave_requests —
 *  collected BEFORE the requests die. The pair carries TWO bindings:
 *  the value-ref `subject_type`/`subject_id` (no FK, polymorphic) and
 *  the FK `leave_requests.workflow_instance_id`. Collecting BOTH arms
 *  is deliberate: a writer that mints an instance with a drifted
 *  `subject_type` literal is still reached through the FK arm (an
 *  instance that survives its subject's erasure leaves a dangling
 *  value-ref pointing at a deleted request — the defect the binding
 *  exists to prevent). Held by value like the file refs — the RESTRICT
 *  child-FK unblocks only after `leave_requests` deletes (manifest
 *  order keeps them first). Tasks die via the instance's CASCADE. */
async function collectSubjectWorkflowInstanceIds(
  client: pg.Client,
  tenantId: string,
  employeeId: string,
): Promise<string[]> {
  const rows = await client.query<{ id: string }>(
    `SELECT i.id
       FROM business.workflow_instances i
      WHERE i.tenant_id = $1
        AND (i.id IN (SELECT r.workflow_instance_id
                        FROM business.leave_requests r
                       WHERE r.tenant_id = $1 AND r.employee_id = $2
                         AND r.workflow_instance_id IS NOT NULL)
          OR (i.subject_type = '${SUBJECT_TYPE_LEAVE_REQUEST}'
              AND i.subject_id IN (SELECT r2.id
                                     FROM business.leave_requests r2
                                    WHERE r2.tenant_id = $1
                                      AND r2.employee_id = $2)))`,
    [tenantId, employeeId],
  );
  return rows.rows.map((r) => r.id);
}

/** Resolve the subject: the employee row (any state — erasure is the
 *  hard floor under soft-delete) + its linked user's id/email. Runs
 *  under the pinned tenant context. */
export async function resolveEraseSubject(
  client: pg.Client,
  tenantId: string,
  employeeId: string,
): Promise<ErasureSubject | undefined> {
  return tx(client, async () => {
    await pinTenant(client, tenantId);
    const emp = await client.query<{ user_id: string | null }>(
      `SELECT user_id FROM business.employees
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, employeeId],
    );
    if (emp.rows[0] === undefined) return undefined;
    const userId = emp.rows[0].user_id;
    let userEmail: string | null = null;
    if (userId !== null) {
      const user = await client.query<{ normalized_email: string }>(
        `SELECT normalized_email FROM business.users
          WHERE tenant_id = $1 AND id = $2`,
        [tenantId, userId],
      );
      userEmail = user.rows[0]?.normalized_email ?? null;
    }
    return { employeeId, userId, userEmail };
  });
}

// ── Export (read path — never pg_dump, always tenant-pinned) ────────

/**
 * Pre-flight: every walk below is manifest-driven — a table the
 * manifest doesn't know would be SILENTLY skipped (the version-skew
 * hazard: a binary older than the schema reports success while rows
 * it never heard of survive — subject erasure leaving PII residue is
 * the exact failure cond 12 exists to bound). The manifest coverage
 * test pins the list to the schema at build time; this is its runtime
 * shadow for deployment skew — refuse loudly and name the unknown
 * tables rather than half-erase.
 */
export async function assertSchemaCoveredByManifest(
  client: pg.Client,
): Promise<void> {
  const known = new Set([
    ...ERASURE_BUSINESS_ENTRIES.map((e) => `business.${e.table}`),
    ...ERASURE_CATALOG_ENTRIES.map((e) => `catalog.${e.table}`),
  ]);
  const live = await client.query<{ name: string }>(
    `SELECT table_schema || '.' || table_name AS name
       FROM information_schema.tables
      WHERE table_schema IN ('business', 'catalog')
        AND table_type = 'BASE TABLE'`,
  );
  const unknown = live.rows.map((r) => r.name).filter((n) => !known.has(n));
  if (unknown.length > 0) {
    throw new Error(
      `erasure: live schema has tables the manifest doesn't know: ` +
        `${unknown.join(", ")} — refusing to erase (the walk would ` +
        `skip them silently; run a binary at the schema's version)`,
    );
  }
}

/**
 * Per-tenant scoped export (`14` §5): every manifest `delete` table's
 * tenant rows + the tenant-keyed catalog set + the tombstone-eligible
 * `tenants` row itself. `tenant_deks` exports row METADATA only (no
 * `wrapped_dek` — key material never crosses into the artifact; the
 * bundle carries plaintext fields instead). `platform_audit_logs`
 * stays exempt — the global chain is not the tenant's data.
 */
export async function exportTenantRows(
  client: pg.Client,
  tenant: ErasureTenant,
): Promise<ErasureTableRows> {
  return tx(client, async () => {
    await pinTenant(client, tenant.id);
    await assertSchemaCoveredByManifest(client);
    const business: Record<string, Record<string, unknown>[]> = {};
    for (const entry of ERASURE_BUSINESS_ENTRIES) {
      if (entry.tenant !== "delete") continue;
      business[`business.${entry.table}`] = (
        await client.query(
          `SELECT * FROM business.${entry.table}
            WHERE tenant_id = $1 ${EXPORT_ORDER}`,
          [tenant.id],
        )
      ).rows as Record<string, unknown>[];
    }
    const catalog: Record<string, Record<string, unknown>[]> = {
      "catalog.tenants": [
        {
          id: tenant.id,
          slug: tenant.slug,
          name: tenant.name,
          status: tenant.status,
          deleted_at: tenant.deletedAt,
        },
      ],
    };
    for (const entry of ERASURE_CATALOG_ENTRIES) {
      if (entry.table === "tenants") continue;
      if (entry.tenant !== "delete" && entry.tenant !== "shred") continue;
      const cols =
        entry.table === "tenant_deks"
          ? "id, tenant_id, purpose, kek_id, status, created_at, rotated_at"
          : "*";
      catalog[`catalog.${entry.table}`] = (
        await client.query(
          `SELECT ${cols} FROM catalog.${entry.table}
            WHERE tenant_id = $1 ${EXPORT_ORDER}`,
          [tenant.id],
        )
      ).rows as Record<string, unknown>[];
    }
    return { business, catalog };
  });
}

/**
 * Per-subject export — the same machinery scoped to one employee:
 * their rows across the `employeeId`-keyed set + the linked user's
 * session/token metadata + the audit rows naming them (they export
 * even though erasure retains the chain — the data is theirs) +
 * their document/qualification file rows + the `identity_stubs` row.
 */
export async function exportSubjectRows(
  client: pg.Client,
  tenantId: string,
  subject: ErasureSubject,
): Promise<ErasureTableRows> {
  return tx(client, async () => {
    await pinTenant(client, tenantId);
    await assertSchemaCoveredByManifest(client);
    const business: Record<string, Record<string, unknown>[]> = {};
    const catalog: Record<string, Record<string, unknown>[]> = {};
    for (const entry of ERASURE_BUSINESS_ENTRIES) {
      for (const rule of entry.subject ?? []) {
        if (rule.via.kind === "subject_file_refs") continue;
        if (rule.via.kind === "leave_request_subject") continue;
        if (!ruleApplies(rule, subject)) continue;
        const pred = subjectPredicate(rule, subject);
        const rows = (
          await client.query(
            `SELECT * FROM business.${entry.table}
              WHERE ${pred.where} ${EXPORT_ORDER}`,
            [tenantId, ...pred.params],
          )
        ).rows as Record<string, unknown>[];
        const key = `business.${entry.table}`;
        business[key] = [...(business[key] ?? []), ...rows];
      }
      if (entry.table === "workflow_instances") {
        const ids =
          subject.employeeId === null
            ? []
            : await collectSubjectWorkflowInstanceIds(
                client,
                tenantId,
                subject.employeeId,
              );
        if (ids.length > 0) {
          business["business.workflow_instances"] = (
            await client.query(
              `SELECT * FROM business.workflow_instances
                WHERE tenant_id = $1 AND id = ANY($2) ${EXPORT_ORDER}`,
              [tenantId, ids],
            )
          ).rows as Record<string, unknown>[];
          // The decision record rides with the instance — the task
          // rows (sequence/kind/status/decidedBy/decidedAt/comment)
          // are the approval history OF the subject's request. Only
          // the collected instances' tasks: tasks the subject was
          // ASSIGNED on others' requests stay out (the requester's
          // data, per the subjectRelease note).
          business["business.workflow_tasks"] = (
            await client.query(
              `SELECT * FROM business.workflow_tasks
                WHERE tenant_id = $1 AND workflow_instance_id = ANY($2)
                ${EXPORT_ORDER}`,
              [tenantId, ids],
            )
          ).rows as Record<string, unknown>[];
        }
      }
      if (entry.table === "file_objects") {
        const refs =
          subject.employeeId === null
            ? []
            : await collectSubjectFileRefs(
                client,
                tenantId,
                subject.employeeId,
              );
        if (refs.length > 0) {
          business["business.file_objects"] = (
            await client.query(
              `SELECT * FROM business.file_objects
                WHERE tenant_id = $1 AND id = ANY($2) ${EXPORT_ORDER}`,
              [tenantId, refs.map((r) => r.id)],
            )
          ).rows as Record<string, unknown>[];
        }
      }
    }
    const stubRule = ERASURE_CATALOG_ENTRIES.find(
      (e) => e.table === "identity_stubs",
    )?.subject?.[0];
    if (stubRule !== undefined && ruleApplies(stubRule, subject)) {
      const pred = subjectPredicate(stubRule, subject);
      catalog["catalog.identity_stubs"] = (
        await client.query(
          `SELECT * FROM catalog.identity_stubs
            WHERE ${pred.where} ${EXPORT_ORDER}`,
          [tenantId, ...pred.params],
        )
      ).rows as Record<string, unknown>[];
    }
    // One row per table in the artifact — a row matching MULTIPLE
    // subject rules on the same table (e.g. `user_tokens` via both
    // `employee_id` and `user_id`) would otherwise export once per
    // rule. `id` keys; serialized-row fallback for composite-PK
    // (id-less) tables.
    for (const key of Object.keys(business)) {
      const seen = new Set<unknown>();
      business[key] = business[key]!.filter((r) => {
        const k = r.id ?? JSON.stringify(r);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    return { business, catalog };
  });
}

// ── Delete (the owner-tier act the grants exist to bound) ───────────

/**
 * Subject erasure (`erase subject`): the manifest's per-rule walk —
 * every listed row dies except the `leave-append-only` set, which is
 * counted and reported. The linked user's credential/token/session
 * rows die with the subject; the `users` principal itself is
 * ANONYMISED (never hard-deleted) when no other employee still links
 * it, so audit and actor FKs remain valid. Single transaction — the
 * erasure commits as one act.
 */
export async function eraseSubjectRows(
  client: pg.Client,
  tenantId: string,
  subject: ErasureSubject,
): Promise<ErasureResult> {
  return tx(client, async () => {
    await pinTenant(client, tenantId);
    await assertSchemaCoveredByManifest(client);
    const deleted: Record<string, number> = {};
    const retained: Record<string, number> = {};
    const notes: string[] = [];

    // Re-read + lock the subject row inside THIS tx — the operator
    // command resolved the account at export time and an HR relink in
    // the gap must abort, not erase the now-unlinked old account while
    // the replacement survives. FOR UPDATE holds the lock to commit.
    const live = await client.query<{ user_id: string | null }>(
      `SELECT user_id FROM business.employees
        WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
      [tenantId, subject.employeeId],
    );
    if (live.rows[0] === undefined) {
      throw new Error(
        `erasure: employee ${subject.employeeId} vanished mid-run`,
      );
    }
    const liveUserId = live.rows[0].user_id;
    if (liveUserId !== subject.userId) {
      throw new Error(
        `erasure: employee ${subject.employeeId} relinked since ` +
          `resolution (${subject.userId ?? "none"} → ` +
          `${liveUserId ?? "none"}) — re-run to erase the current account`,
      );
    }

    // Pointer release FIRST — NULL the inbound columns that RESTRICT
    // the subject's own row delete (self-FKs, scope_manager_id).
    for (const rel of ERASURE_MANIFEST.subjectRelease) {
      if (rel.scope !== "employee") continue;
      if (rel.table === "user_roles" && rel.column === "scope_manager_id") {
        // adr/0009's scope-shape CHECK makes a bare NULL release
        // impossible when the erased manager was the binding's ONLY
        // scope bound (`scoped` requires at least one scope_* column).
        // Keeping the row would both RESTRICT-block the employee delete
        // and — much worse — risk reinterpreting an emptied bound as a
        // wider grant. The least-privilege release is therefore:
        // delete sole-manager bindings; NULL the manager arm only when
        // another explicit bound still carries the scoped row.
        await client.query(
          `DELETE FROM business.user_roles
            WHERE tenant_id = $1 AND scope_manager_id = $2
              AND scope_department_id IS NULL
              AND scope_location_id IS NULL
              AND scope_group_id IS NULL`,
          [tenantId, subject.employeeId],
        );
        await client.query(
          `UPDATE business.user_roles
              SET scope_manager_id = NULL, rowversion = rowversion + 1
            WHERE tenant_id = $1 AND scope_manager_id = $2`,
          [tenantId, subject.employeeId],
        );
        continue;
      }
      await client.query(
        `UPDATE business.${rel.table}
           SET ${rel.column} = NULL, rowversion = rowversion + 1
          WHERE tenant_id = $1 AND ${rel.column} = $2`,
        [tenantId, subject.employeeId],
      );
    }

    const fileRefs = await collectSubjectFileRefs(
      client,
      tenantId,
      subject.employeeId,
    );
    // The bound workflow-instance ids are likewise held by value —
    // the requests they bind die earlier in the walk, and the
    // instance's subjectId value-ref can't re-derive the employee
    // binding afterwards.
    const workflowInstanceIds = await collectSubjectWorkflowInstanceIds(
      client,
      tenantId,
      subject.employeeId,
    );
    // The byte-sweep list is what the file delete actually removes —
    // populated inside the walk (shared refs stay tenant-side).
    let deletedFileRefs: ErasureFileRef[] = [];

    // workflow-reporting §14.1 [DECIDED] — subject erasure purges ALL
    // report artifacts in the tenant. CSVs are multi-subject derived
    // data and are not row-addressable by employee, so the broad purge
    // is the compliant shape (the narrower subject-indexed design is
    // D-P5-8's deferral, not an implementation liberty). Execution
    // metadata is RETAINED: the linkage NULLs, the file rows die, and
    // the bytes join the post-commit sweep. Runs before the manifest
    // walk inside the same tx — a straggler abort rolls the un-linking
    // back with everything else.
    // In-flight exports must not survive the erasure commit: a running
    // export has already buffered rows but holds no artifact yet, so the
    // linkage purge below cannot reach it. Cancelling every non-terminal
    // execution in the same transaction arms the worker's own observance
    // — the per-batch status re-check, the queued→running claim guard,
    // and the completing status-guarded UPDATE all fail closed, and the
    // completion path deletes its just-written file row. (CWE-459 review
    // finding: published-after-erasure CSVs.)
    // Serialize against export admission and claiming BEFORE cancelling:
    // without the shared tenant lock, an export minted after the
    // cancellation UPDATE escapes it, and its job can evaluate the
    // pre-commit state (the old export still running), complete cleanly,
    // and strand the queued FIFO head behind a finished job. Mint and
    // claim take the same two-int advisory lock, so every claim now
    // evaluates the post-commit truth and every mint lands strictly
    // before or after this transaction. (Queue-stall review finding.)
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext($1), hashtext('report-export-queue'))`,
      [tenantId],
    );
    const cancelledExports = await client.query(
      `UPDATE business.report_executions
          SET status = 'cancelled', completed_at = now(), updated_at = now(),
               rowversion = rowversion + 1
        WHERE tenant_id = $1 AND status IN ('queued', 'running')`,
      [tenantId],
    );
    if ((cancelledExports.rowCount ?? 0) > 0) {
      notes.push(
        `${cancelledExports.rowCount} in-flight report execution(s) cancelled — ` +
          `an export must never publish erased subject data after the commit`,
      );
    }

    const reportArtifactPurge = await client.query<ErasureFileRef>(
      `WITH doomed AS (
         SELECT x.id AS execution_id, x.file_object_id
           FROM business.report_executions x
          WHERE x.tenant_id = $1 AND x.file_object_id IS NOT NULL
       ), unlinked AS (
         UPDATE business.report_executions x
            SET file_object_id = NULL, updated_at = now(),
               rowversion = rowversion + 1
           FROM doomed d
          WHERE x.tenant_id = $1 AND x.id = d.execution_id
       )
       DELETE FROM business.file_objects f USING doomed d
        WHERE f.tenant_id = $1 AND f.id = d.file_object_id
       RETURNING f.id, f.bucket,
                 f.storage_key AS "storageKey",
                 f.original_name AS "originalName"`,
      [tenantId],
    );
    if ((reportArtifactPurge.rowCount ?? 0) > 0) {
      deleted["business.file_objects"] =
        (deleted["business.file_objects"] ?? 0) +
        (reportArtifactPurge.rowCount ?? 0);
      notes.push(
        `${reportArtifactPurge.rowCount} report artifact(s) purged — ` +
          `workflow-reporting §14.1's broad multi-subject purge; ` +
          `execution metadata retained`,
      );
    }

    let userRetainedByLink = false;
    for (const entry of ERASURE_BUSINESS_ENTRIES) {
      for (const rule of entry.subject ?? []) {
        const key = `business.${entry.table}`;
        if (rule.mode === "anonymize") {
          if (
            entry.table !== "users" ||
            rule.scope !== "user" ||
            rule.via.kind !== "self"
          ) {
            throw new Error(
              `erasure manifest: unsupported anonymize shape (${entry.table})`,
            );
          }
          if (subject.userId === null) continue;
          // A shared login still serving another employee is not this
          // subject's principal to erase. The erased employee's own row
          // is already gone at this point in manifest order, so any
          // surviving link is by definition somebody else's.
          const links = await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM business.employees
              WHERE tenant_id = $1 AND user_id = $2`,
            [tenantId, subject.userId],
          );
          if ((links.rows[0]?.n ?? 0) > 0) {
            userRetainedByLink = true;
            notes.push(
              `users row ${subject.userId} retained — still referenced ` +
                `by another employees row (shared account)`,
            );
            continue;
          }
          const res = await client.query(
            `UPDATE business.users
                SET email = NULL,
                    normalized_email = NULL,
                    display_name = 'Erased principal',
                    status = 'revoked',
                    platform_user_id = NULL,
                    is_visible = false,
                    password_hash = $4,
                    totp_secret = NULL,
                    mfa_enabled = false,
                    rowversion = rowversion + 1,
                    updated_by = $3,
                    updated_at = now()
              WHERE tenant_id = $1 AND id = $2`,
            [
              tenantId,
              subject.userId,
              SYSTEM_PRINCIPAL_ID,
              SEED_PLACEHOLDER_PASSWORD_HASH,
            ],
          );
          retained[key] = (retained[key] ?? 0) + (res.rowCount ?? 0);
          if ((res.rowCount ?? 0) > 0) {
            notes.push(
              `users row ${subject.userId} anonymised — principal retained ` +
                `for actor-FK integrity (status='revoked')`,
            );
          }
          continue;
        }
        if (rule.via.kind === "subject_file_refs") {
          if (fileRefs.length > 0) {
            // Delete ONLY refs no surviving row still needs — a file
            // shared across employees (the same certificate on two
            // qualifications) RESTRICT-blocks the delete otherwise.
            // The byte-sweep list is the rows ACTUALLY deleted: a
            // shared file keeps its bytes too — another employee's
            // record still resolves it.
            const res = await client.query<ErasureFileRef>(
              `DELETE FROM business.file_objects f
                WHERE f.tenant_id = $1 AND f.id = ANY($2)
                  AND NOT EXISTS (
                    SELECT 1 FROM business.employee_documents d
                     WHERE d.tenant_id = $1 AND d.file_object_id = f.id)
                  AND NOT EXISTS (
                    SELECT 1 FROM business.employee_qualifications q
                     WHERE q.tenant_id = $1
                       AND q.attachment_file_object_id = f.id)
                  AND NOT EXISTS (
                    SELECT 1 FROM business.import_jobs j
                     WHERE j.tenant_id = $1 AND j.file_object_id = f.id)
                  AND NOT EXISTS (
                    SELECT 1 FROM business.leave_requests r
                     WHERE r.tenant_id = $1
                       AND r.attachment_file_object_id = f.id)
                  AND NOT EXISTS (
                    SELECT 1 FROM business.employees e
                      JOIN business.custom_field_definitions cd
                        ON cd.tenant_id = e.tenant_id
                       AND cd.target = 'employee'
                       AND cd.type IN ('file', 'image')
                     WHERE e.tenant_id = $1
                       AND e.id <> $3
                       AND e.custom_fields ? cd.key
                       AND lower(e.custom_fields ->> cd.key) = f.id::text)
                RETURNING f.id, f.bucket,
                          f.storage_key AS "storageKey",
                          f.original_name AS "originalName"`,
              [tenantId, fileRefs.map((r) => r.id), subject.employeeId],
            );
            deleted[key] = (deleted[key] ?? 0) + (res.rowCount ?? 0);
            deletedFileRefs = res.rows;
            const kept = fileRefs.length - res.rows.length;
            if (kept > 0) {
              notes.push(
                `${kept} file_objects row(s) retained — still ` +
                  `referenced by other rows (shared attachment); ` +
                  `bytes kept`,
              );
            }
          }
          continue;
        }
        if (rule.via.kind === "leave_request_subject") {
          if (workflowInstanceIds.length > 0) {
            // The subject's requests are already gone (manifest
            // order) — the collected ids delete by value. The
            // NOT-EXISTS guard keeps an instance a SURVIVING request
            // still binds (the file_objects shared-ref precedent):
            // an anomalous second binding keeps the row rather than
            // RESTRICT-blocking the walk. Tasks cascade — counted
            // first so the delete ledger reports them (the CASCADE
            // removes them silently; a zero-count task line would
            // read as nothing dying).
            const doomed = await client.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM business.workflow_tasks wt
                WHERE wt.tenant_id = $1
                  AND wt.workflow_instance_id IN (
                    SELECT i.id FROM business.workflow_instances i
                     WHERE i.tenant_id = $1 AND i.id = ANY($2)
                       AND NOT EXISTS (
                         SELECT 1 FROM business.leave_requests r
                          WHERE r.tenant_id = $1
                            AND r.workflow_instance_id = i.id))`,
              [tenantId, workflowInstanceIds],
            );
            const res = await client.query(
              `DELETE FROM business.workflow_instances i
                WHERE i.tenant_id = $1 AND i.id = ANY($2)
                  AND NOT EXISTS (
                    SELECT 1 FROM business.leave_requests r
                     WHERE r.tenant_id = $1
                       AND r.workflow_instance_id = i.id)`,
              [tenantId, workflowInstanceIds],
            );
            deleted[key] = (deleted[key] ?? 0) + (res.rowCount ?? 0);
            deleted["business.workflow_tasks"] =
              (deleted["business.workflow_tasks"] ?? 0) +
              (doomed.rows[0]?.n ?? 0);
            const kept = workflowInstanceIds.length - (res.rowCount ?? 0);
            if (kept > 0) {
              notes.push(
                `${kept} workflow_instances row(s) retained — still ` +
                  `bound by a surviving leave_request`,
              );
            }
          }
          continue;
        }
        if (!ruleApplies(rule, subject)) continue;
        const pred = subjectPredicate(rule, subject);
        if (rule.mode === "leave-append-only") {
          const res = await client.query<{ n: number }>(
            `SELECT count(*)::int AS n FROM business.${entry.table}
              WHERE ${pred.where}`,
            [tenantId, ...pred.params],
          );
          retained[key] = (retained[key] ?? 0) + (res.rows[0]?.n ?? 0);
          continue;
        }
        if (rule.scope === "user" && subject.userId === null) continue;
        const res = await client.query(
          `DELETE FROM business.${entry.table} WHERE ${pred.where}`,
          [tenantId, ...pred.params],
        );
        deleted[key] = (deleted[key] ?? 0) + (res.rowCount ?? 0);
      }
    }
    if (userRetainedByLink) {
      notes.push("user-scope rows retained alongside the shared users row");
    }

    // Catalog side — the sign-in discovery stub (tenant-scoped column,
    // user-or-email predicate). Audit-side PlatformAuditLog rows for
    // the erasure itself are the operator command's job, not the
    // engine's.
    const stubRule = ERASURE_CATALOG_ENTRIES.find(
      (e) => e.table === "identity_stubs",
    )?.subject?.[0];
    if (stubRule !== undefined && ruleApplies(stubRule, subject)) {
      const pred = subjectPredicate(stubRule, subject);
      const res = await client.query(
        `DELETE FROM catalog.identity_stubs WHERE ${pred.where}`,
        [tenantId, ...pred.params],
      );
      deleted["catalog.identity_stubs"] = res.rowCount ?? 0;
    }

    // Straggler sweep — a row for this subject committed MID-WALK
    // (a write raced the erase) survives its table's delete statement.
    // Any covered-table survivor aborts the walk — the rollback leaves
    // the subject intact and the retry re-takes it.
    const stragglers: string[] = [];
    for (const entry of ERASURE_BUSINESS_ENTRIES) {
      for (const rule of entry.subject ?? []) {
        if (
          rule.mode !== "delete" ||
          rule.via.kind === "subject_file_refs" ||
          rule.via.kind === "leave_request_subject"
        ) {
          continue;
        }
        if (!ruleApplies(rule, subject)) continue;
        const pred = subjectPredicate(rule, subject);
        if (entry.table === "users" && rule.via.kind === "self") {
          if (userRetainedByLink || subject.userId === null) continue;
        }
        const res = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM business.${entry.table}
            WHERE ${pred.where}`,
          [tenantId, ...pred.params],
        );
        if ((res.rows[0]?.n ?? 0) > 0) {
          stragglers.push(`business.${entry.table}`);
        }
      }
    }
    if (stragglers.length > 0) {
      throw new Error(
        `erasure: subject rows landed mid-walk (${stragglers.join(", ")}) ` +
          `— an in-flight write raced the erase; re-run`,
      );
    }

    const auditRows = retained["business.audit_logs"];
    if (auditRows !== undefined && auditRows > 0) {
      notes.push(
        `${auditRows} audit_logs row(s) retained — leave-append-only ` +
          `posture (hash chain integrity)`,
      );
    }
    return {
      deleted,
      retained,
      fileRefs: [...deletedFileRefs, ...reportArtifactPurge.rows],
      notes,
    };
  });
}

/**
 * Tenant erasure (`erase tenant`): the full manifest walk — self-FK
 * NULL-ing then per-table `tenant_id` delete for every `delete`
 * disposition, the catalog `delete` set, and the `tenants` tombstone
 * (`status='deleting'` + `deleted_at` — the CHECK's terminal
 * vocabulary; the partial slug unique releases the name). The
 * `tenant_deks` rows die via `TenantDekService.shred` api-side AFTER
 * this commits (the contract the card names; the shred is re-runnable
 * if the process dies between). `platform_audit_logs` is exempt —
 * the erasure itself lands there.
 */
/** The quiescence commit — `status='deleting'` resolves as
 *  TENANT_UNRESOLVED at the api layer (tenant resolution fails closed
 *  on any non-'active' status), so requests/jobs stop re-establishing
 *  tenant context the moment this commits. It runs in its OWN
 *  transaction BEFORE the export/delete sequence so the write-block
 *  is committed-visible to writers, not private to the walk tx.
 *  Idempotent — a re-driven erasure no-ops. */
export async function tombstoneTenant(
  client: pg.Client,
  tenant: ErasureTenant,
): Promise<void> {
  await client.query(
    `UPDATE catalog.tenants
        SET status = 'deleting', deleted_at = now(), updated_at = now()
      WHERE id = $1 AND status <> 'deleting'`,
    [tenant.id],
  );
}

export async function eraseTenantRows(
  client: pg.Client,
  tenant: ErasureTenant,
): Promise<ErasureResult> {
  return tx(client, async () => {
    await pinTenant(client, tenant.id);
    await assertSchemaCoveredByManifest(client);
    const deleted: Record<string, number> = {};
    const retained: Record<string, number> = {};
    const notes: string[] = [];

    const fileRefs = await collectTenantFileRefs(client, tenant.id);
    for (const entry of ERASURE_BUSINESS_ENTRIES) {
      if (entry.tenant !== "delete") continue;
      for (const col of entry.selfNull ?? []) {
        await client.query(
          `UPDATE business.${entry.table}
             SET ${col} = NULL, rowversion = rowversion + 1
            WHERE tenant_id = $1 AND ${col} IS NOT NULL`,
          [tenant.id],
        );
      }
      const res = await client.query(
        `DELETE FROM business.${entry.table} WHERE tenant_id = $1`,
        [tenant.id],
      );
      deleted[`business.${entry.table}`] = res.rowCount ?? 0;
    }
    for (const entry of ERASURE_CATALOG_ENTRIES) {
      if (entry.tenant !== "delete") continue;
      const res = await client.query(
        `DELETE FROM catalog.${entry.table} WHERE tenant_id = $1`,
        [tenant.id],
      );
      deleted[`catalog.${entry.table}`] = res.rowCount ?? 0;
    }
    // Straggler sweep — a row committed MID-WALK by an in-flight
    // write (admitted before the tombstone landed) survives its
    // table's delete statement. Any covered-table survivor aborts
    // the walk: the rollback leaves the tenant's rows intact and the
    // tombstone holds the write-block, so the retry is a clean no-op
    // re-drive.
    const stragglers: string[] = [];
    for (const entry of ERASURE_BUSINESS_ENTRIES) {
      if (entry.tenant !== "delete") continue;
      const res = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM business.${entry.table}
          WHERE tenant_id = $1`,
        [tenant.id],
      );
      if ((res.rows[0]?.n ?? 0) > 0) {
        stragglers.push(`business.${entry.table}`);
      }
    }
    for (const entry of ERASURE_CATALOG_ENTRIES) {
      if (entry.tenant !== "delete") continue;
      const res = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM catalog.${entry.table}
          WHERE tenant_id = $1`,
        [tenant.id],
      );
      if ((res.rows[0]?.n ?? 0) > 0) {
        stragglers.push(`catalog.${entry.table}`);
      }
    }
    if (stragglers.length > 0) {
      throw new Error(
        `erasure: tenant rows landed mid-walk (${stragglers.join(", ")}) ` +
          `— an in-flight write raced the erase; re-run`,
      );
    }

    // Tombstone — `deleting` is the CHECK's terminal vocabulary; the
    // row stays as the erasure's marker (a hard delete would erase
    // the only record that a tenant ever existed here). Normally
    // already set by `tombstoneTenant` pre-walk — kept here so the
    // engine stays whole when invoked without it.
    await client.query(
      `UPDATE catalog.tenants
          SET status = 'deleting', deleted_at = now(), updated_at = now()
        WHERE id = $1`,
      [tenant.id],
    );
    notes.push(
      "tenants row tombstoned (status='deleting', deleted_at set) — " +
        "slug released for re-registration",
    );
    notes.push(
      "tenant_deks: shred runs via TenantDekService post-commit " +
        "(crypto-shred contract + audit row)",
    );
    return { deleted, retained, fileRefs, notes };
  });
}

/** Every file object the tenant owns — returned for byte deletion. */
async function collectTenantFileRefs(
  client: pg.Client,
  tenantId: string,
): Promise<ErasureFileRef[]> {
  const rows = await client.query<ErasureFileRef>(
    `SELECT id, bucket, storage_key AS "storageKey",
            original_name AS "originalName"
       FROM business.file_objects
      WHERE tenant_id = $1
      ORDER BY id`,
    [tenantId],
  );
  return rows.rows;
}
