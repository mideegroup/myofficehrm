import type pg from "pg";

import {
  ERASURE_BUSINESS_ENTRIES,
  ERASURE_CATALOG_ENTRIES,
  ERASURE_MANIFEST,
  type ErasureSubjectRule,
} from "./erasure-manifest.js";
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
  opts: { includeDeleting?: boolean } = {},
): Promise<ErasureTenant | undefined> {
  const rows = await client.query<ErasureTenant>(
    `SELECT id, slug, name, status,
            deleted_at::text AS "deletedAt"
       FROM catalog.tenants
      WHERE slug = $1 ${opts.includeDeleting ? "" : "AND deleted_at IS NULL"}`,
    [slug],
  );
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
 *  `employee_qualifications.attachment_file_object_id` (RESTRICT —
 *  the refs must be held by value, not re-derived mid-walk). */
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
                         AND attachment_file_object_id IS NOT NULL))`,
    [tenantId, employeeId],
  );
  return rows.rows;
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
    const business: Record<string, Record<string, unknown>[]> = {};
    const catalog: Record<string, Record<string, unknown>[]> = {};
    for (const entry of ERASURE_BUSINESS_ENTRIES) {
      for (const rule of entry.subject ?? []) {
        if (rule.mode === "anonymize") {
          throw new Error(
            `erasure manifest: anonymize not implemented (${entry.table})`,
          );
        }
        if (rule.via.kind === "subject_file_refs") continue;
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
      if (entry.table === "file_objects") {
        const refs = await collectSubjectFileRefs(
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
 * counted and reported. The linked user's account rows die with the
 * subject; the `users` row itself falls only when no OTHER employee
 * still references it (a shared account is degenerate but safe).
 * Single transaction — the erasure commits as one act.
 */
export async function eraseSubjectRows(
  client: pg.Client,
  tenantId: string,
  subject: ErasureSubject,
): Promise<ErasureResult> {
  return tx(client, async () => {
    await pinTenant(client, tenantId);
    const deleted: Record<string, number> = {};
    const retained: Record<string, number> = {};
    const notes: string[] = [];

    // Pointer release FIRST — NULL the inbound columns that RESTRICT
    // the subject's own row delete (self-FKs, scope_manager_id).
    for (const rel of ERASURE_MANIFEST.subjectRelease) {
      if (rel.scope !== "employee") continue;
      await client.query(
        `UPDATE business.${rel.table} SET ${rel.column} = NULL
          WHERE tenant_id = $1 AND ${rel.column} = $2`,
        [tenantId, subject.employeeId],
      );
    }

    const fileRefs = await collectSubjectFileRefs(
      client,
      tenantId,
      subject.employeeId,
    );

    let userRetainedByLink = false;
    for (const entry of ERASURE_BUSINESS_ENTRIES) {
      for (const rule of entry.subject ?? []) {
        const key = `business.${entry.table}`;
        if (rule.mode === "anonymize") {
          throw new Error(
            `erasure manifest: anonymize not implemented (${entry.table})`,
          );
        }
        if (rule.via.kind === "subject_file_refs") {
          if (fileRefs.length > 0) {
            const res = await client.query(
              `DELETE FROM business.file_objects
                WHERE tenant_id = $1 AND id = ANY($2)`,
              [tenantId, fileRefs.map((r) => r.id)],
            );
            deleted[key] = (deleted[key] ?? 0) + (res.rowCount ?? 0);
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
        if (entry.table === "users" && rule.via.kind === "self") {
          // The account dies only when this subject was its sole
          // employee link — a shared user serves other employees and
          // their rows MUST stay (per-scope, not per-account).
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
        }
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

    const auditRows = retained["business.audit_logs"];
    if (auditRows !== undefined && auditRows > 0) {
      notes.push(
        `${auditRows} audit_logs row(s) retained — leave-append-only ` +
          `posture (hash chain integrity)`,
      );
    }
    return { deleted, retained, fileRefs, notes };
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
export async function eraseTenantRows(
  client: pg.Client,
  tenant: ErasureTenant,
): Promise<ErasureResult> {
  return tx(client, async () => {
    await pinTenant(client, tenant.id);
    const deleted: Record<string, number> = {};
    const retained: Record<string, number> = {};
    const notes: string[] = [];

    const fileRefs = await collectTenantFileRefs(client, tenant.id);
    for (const entry of ERASURE_BUSINESS_ENTRIES) {
      if (entry.tenant !== "delete") continue;
      for (const col of entry.selfNull ?? []) {
        await client.query(
          `UPDATE business.${entry.table} SET ${col} = NULL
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
    // Tombstone — `deleting` is the CHECK's terminal vocabulary; the
    // row stays as the erasure's marker (a hard delete would erase
    // the only record that a tenant ever existed here).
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
