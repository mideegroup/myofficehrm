import "reflect-metadata";

import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import type { INestApplicationContext } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  AccountErasurePreconditionError,
  connectErasure,
  deleteAccountFixtures,
  eraseAccountRows,
  eraseSubjectRows,
  eraseTenantRows,
  exportSubjectRows,
  exportTenantRows,
  findTenantForErasure,
  resolveEraseSubject,
  SUBJECT_TYPE_LEAVE_REQUEST,
  SYSTEM_PRINCIPAL_ID,
  tombstoneTenant,
  WORKFLOW_TYPE_LEAVE_REQUEST,
  type ErasureSubject,
  type ErasureTenant,
} from "@myofficehrm/db-business";
import type { StorageProvider } from "@myofficehrm/sdk";
import type { TenantId } from "@myofficehrm/types";

import { PlatformAuditWriter } from "./catalog/audit/platform-audit-writer.js";
import { AuditWriter } from "./shared/audit/audit-writer.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { DekNotFoundError } from "./shared/crypto/errors.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { STORAGE_PROVIDER } from "./shared/documents/storage-provider.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import { seedSystemPrincipalFixture } from "./shared/testing/principal-fixtures.js";

/**
 * P2-T14 / adr/0007 cond 12 — the erasure arc proven end-to-end on a
 * real database, the same calls `erase.ts` orchestrates:
 *
 *  • `export` — the subject/tenant rowset + file bytes + manifest
 *    (engine assertions here cover the artifact's `tables`/`files`
 *    payload; the filesystem write itself is erase.ts's thin shell)
 *  • `subject` — every `employeeId`-keyed row dies FK-complete, the
 *    linked user's credential/session rows die, their principal is
 *    anonymised rather than deleted, the sibling employee is untouched,
 *    `audit_logs` stays (leave-append-only), the tenant DEK survives
 *  • `tenant` — every tenant-keyed row dies, the tenant tombstones,
 *    the DEK shreds (post-shred ciphertext → DekNotFoundError), the
 *    file bytes delete through the provider
 *  • DEK lifecycle lands on `catalog.platform_audit_logs` (14 §6)
 *  • posture intact — `inspectPosture`/`diffPosture` stay clean after
 *    the arc (the owner-tier teardown didn't trip the audit)
 *
 * DB-gated: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL (the api
 * pools) + MIGRATION_DATABASE_URL (the owner-tier erasure client).
 * KMS_MASTER_KEY is NOT part of the gate — like
 * `crypto.integration.spec.ts` the spec self-provides a scratch KEK
 * when the env carries none, so the proof EXECUTES wherever the DB
 * gate holds (a spec that skips in CI is a dead proof — B2's
 * lesson); the tenant_deks rows are still REAL (`CryptoModule`'s
 * CatalogTenantKeyStore, not the in-memory spec shim — shred must
 * die real rows). `FILE_STORAGE_ROOT` is pinned to a temp dir
 * before the module boot so spec bytes never touch the deployment
 * root.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
if (DB && !process.env.KMS_MASTER_KEY) {
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
}
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 120_000;

const slug = `era-${randomUUID().slice(0, 8)}`;
let storageRoot = "";

let app: INestApplicationContext;
let client: Awaited<ReturnType<typeof connectErasure>>;
let dek: TenantDekService;
let storage: StorageProvider;
let audit: PlatformAuditWriter;
let businessAudit: AuditWriter;
let authRepo: AuthRepository;
let tenantContext: TenantContext;
/** Fixture Accounts — owner-tier hard delete at teardown (the product
 *  path tombstones; app_runtime can't delete append-only children). */
const accountIds: string[] = [];

interface Seed {
  tenant: ErasureTenant;
  userId1: string;
  userId2: string;
  /** The catalog Accounts behind u1/u2 (adr/0008 — value refs). */
  accountId1: string;
  accountId2: string;
  employeeId1: string;
  employeeId2: string;
  departmentId: string;
  fileIds: {
    doc: string;
    qual: string;
    imp: string;
    leave: string;
    custom: string;
  };
  workflowInstanceIds: {
    bound: string;
    sibling: string;
    armFk: string;
    armValue: string;
  };
  reportExecutions: {
    /** Requested by the subject — execution metadata survives erasure. */
    subject: string;
    /** Requested by the sibling — its artifact dies anyway (broad purge). */
    sibling: string;
  };
  reportArtifactIds: { subject: string; sibling: string };
  dekCipher: string;
}

async function q(text: string, params: unknown[] = []) {
  return client.query(text, params);
}

/**
 * Tenant-pinned count — the verification reads run under the SAME
 * FORCE-RLS posture the engine does: without
 * `app.current_tenant_id` set, the owner role sees ZERO rows and a
 * "0 rows left" assertion would be vacuous. Every count pins the
 * context inside its own transaction (set_config local semantics —
 * the pin never leaks into the next statement).
 */
async function count(
  tenantId: string,
  table: string,
  where: string,
  params: unknown[],
): Promise<number> {
  const rows = await sel<{ n: number }>(
    tenantId,
    `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`,
    params,
  );
  return rows[0]?.n ?? 0;
}

/** Pinned select — the business-schema counterpart of `count`: one
 *  statement inside a context-pinned transaction (RLS local set).
 *  Callers keep `tenant_id = $1`-style predicates and pass params
 *  verbatim — the helper pins the context, never rewrites SQL. */
async function sel<T extends Record<string, unknown>>(
  tenantId: string,
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  await client.query("BEGIN");
  try {
    await client.query(
      "SELECT set_config('app.current_tenant_id', $1::text, true)",
      [tenantId],
    );
    const res = await client.query<T>(text, params);
    await client.query("COMMIT");
    return res.rows;
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  }
}

async function seedScratchTenant(seedSlug = slug): Promise<Seed> {
  const tenantId = randomUUID();
  await q(
    `INSERT INTO catalog.tenants (id, slug, name, status, region, plan_code)
     VALUES ($1, $2, 'Erasure Spec', 'active', 'dev', 'free')`,
    [tenantId, seedSlug],
  );
  // The real DEK + its lifecycle audit row (CatalogDekAudit lands
  // `tenant.dek.ensure` on the platform chain).
  await dek.ensureDek(tenantId);
  const cipher = await dek.encryptField({
    tenantId,
    field: "tax_identifiers.value",
    plaintext: "SPEC-TIN-9901",
  });
  const bankCipher = await dek.encryptField({
    tenantId,
    field: "bank_accounts.account_number",
    plaintext: "000111222333",
  });

  // adr/0008: u1/u2 bind REAL catalog Accounts (credential-bearing —
  // the Account-erasure leg proves the tombstone scrubs them) by value.
  const acct1 = randomUUID();
  const acct2 = randomUUID();
  await q(
    `INSERT INTO catalog.platform_users
       (id, display_name, password_hash, password_profile_length,
        password_profile_classes, status, mfa_enabled, totp_secret,
        last_password_change_at)
     VALUES ($1, 'Era One', 'spec-account-hash', 14, 7, 'active', true,
             'pdek1.spec.cipher', now()),
            ($2, 'Era Two', 'spec-account-hash', 14, 7, 'active', false,
             NULL, now())`,
    [acct1, acct2],
  );
  await q(
    `INSERT INTO catalog.account_emails
       (platform_user_id, email, normalized_email, kind, verified_at)
     VALUES ($1, $3, $3, 'primary', now()), ($2, $4, $4, 'primary', now())`,
    [acct1, acct2, `e1@${seedSlug}.invalid`, `e2@${seedSlug}.invalid`],
  );
  accountIds.push(acct1, acct2);

  const u1 = randomUUID();
  const u2 = randomUUID();
  const uApi = randomUUID();
  const e1 = randomUUID();
  const e2 = randomUUID();
  const d1 = randomUUID();
  const le1 = randomUUID();
  const g1 = randomUUID();
  const p1 = randomUUID();
  const loc1 = randomUUID();
  const hc1 = randomUUID();
  const ws1 = randomUUID();
  const s1 = randomUUID();
  const qt1 = randomUUID();
  const r1 = randomUUID();
  const perm1 = randomUUID();
  const sg1 = randomUUID();
  const fDoc = randomUUID();
  const fQual = randomUUID();
  const fImp = randomUUID();
  const rd1 = randomUUID();
  const rxSub = randomUUID();
  const rxSib = randomUUID();
  const fRepSub = randomUUID();
  const fRepSib = randomUUID();
  const lt1 = randomUUID();
  const lp1 = randomUUID();
  const lr1 = randomUUID();
  const lr2 = randomUUID();
  const wi1 = randomUUID();
  const wi2 = randomUUID();
  const lr3 = randomUUID();
  const lr4 = randomUUID();
  const wi3 = randomUUID();
  const wi4 = randomUUID();
  const fLeave = randomUUID();
  const fCustom = randomUUID();

  await client.query("BEGIN");
  try {
    await q("SELECT set_config('app.current_tenant_id', $1::text, true)", [
      tenantId,
    ]);
    // users — the invariant-carrying principal set: the tenant's
    // system_job principal first (erasure stamps it as the anonymising
    // actor), then u1/u2 bound to their catalog Accounts (no credential
    // on the principal — adr/0008), plus one api_user to own the API
    // key. e1→u1, e2→u2.
    await q(
      `INSERT INTO business.users
         (tenant_id, id, user_type, platform_user_id, is_visible,
          email, normalized_email, display_name, status, created_by)
       VALUES ($1, $2, 'system_job', NULL, false,
               NULL, NULL, 'System Job', 'active', $2)`,
      [tenantId, SYSTEM_PRINCIPAL_ID],
    );
    await q(
      `INSERT INTO business.users
         (tenant_id, id, platform_user_id, email, normalized_email,
          display_name, status)
       VALUES ($1, $2, $3, $4, $4, 'Era One', 'active'),
              ($1, $5, $6, $7, $7, 'Era Two', 'active')`,
      [
        tenantId,
        u1,
        acct1,
        `e1@${seedSlug}.invalid`,
        u2,
        acct2,
        `e2@${seedSlug}.invalid`,
      ],
    );
    await q(
      `INSERT INTO business.users
         (tenant_id, id, user_type, platform_user_id, email, normalized_email,
          display_name, status)
       VALUES ($1, $2, 'api_user', NULL, NULL, NULL, 'Spec API', 'active')`,
      [tenantId, uApi],
    );
    // Org nodes first — employees FKs them; departments.manager_id
    // backfills after employees exist (the circular is the same one
    // the runtime seed resolves two-phase).
    await q(
      `INSERT INTO business.legal_entities
         (tenant_id, id, name, code, country, currency_code, timezone)
       VALUES ($1, $2, 'EraCo', 'era', 'LK', 'LKR', 'Asia/Colombo')`,
      [tenantId, le1],
    );
    await q(
      `INSERT INTO business.departments (tenant_id, id, name, code)
       VALUES ($1, $2, 'Ops', 'ops')`,
      [tenantId, d1],
    );
    await q(
      `INSERT INTO business.locations (tenant_id, id, name, code, country, timezone)
       VALUES ($1, $2, 'HQ', 'hq', 'LK', 'Asia/Colombo')`,
      [tenantId, loc1],
    );
    await q(
      `INSERT INTO business.holiday_calendars (tenant_id, id, name, country)
       VALUES ($1, $2, 'LK Public', 'LK')`,
      [tenantId, hc1],
    );
    await q(
      `INSERT INTO business.holidays (tenant_id, calendar_id, date, name, type)
       VALUES ($1, $2, '2026-01-01', 'New Year', 'public')`,
      [tenantId, hc1],
    );
    await q(
      `INSERT INTO business.work_schedules
         (tenant_id, id, name, weekly_pattern, hours_per_week, timezone)
       VALUES ($1, $2, 'Std', '{}'::jsonb, 40, 'Asia/Colombo')`,
      [tenantId, ws1],
    );
    await q(
      `INSERT INTO business.grades (tenant_id, id, name, rank)
       VALUES ($1, $2, 'G1', 1)`,
      [tenantId, g1],
    );
    await q(
      `INSERT INTO business.positions
         (tenant_id, id, title, code, department_id, grade_id)
       VALUES ($1, $2, 'Dev', 'dev', $3, $4)`,
      [tenantId, p1, d1, g1],
    );
    await q(
      `INSERT INTO business.cost_centers (tenant_id, code, name, legal_entity_id)
       VALUES ($1, 'cc1', 'CC One', $2)`,
      [tenantId, le1],
    );
    // employees — bound to every org node (the RESTRICT coverage the
    // teardown exercises); e2 reports to e1 (subjectRelease NULLs it).
    await q(
      `INSERT INTO business.employees
         (tenant_id, id, first_name, last_name, status, user_id, manager_id,
          legal_entity_id, department_id, position_id, location_id,
          work_schedule_id, holiday_calendar_id)
       VALUES ($1, $2, 'Era', 'One', 'active', $3, NULL, $4, $5, $6, $7, $8, $9),
              ($1, $10, 'Era', 'Two', 'active', $11, $2, $4, $5, $6, $7, $8, $9)`,
      [tenantId, e1, u1, le1, d1, p1, loc1, ws1, hc1, e2, u2],
    );
    // The department's manager pointer targets the subject — the
    // subjectRelease NULLs it on erasure.
    await q(
      `UPDATE business.departments SET manager_id = $3
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, d1, e1],
    );
    // employments — e1's carries manager e2; e2's carries manager e1
    // (the release target), both bound to the org nodes so tenant
    // teardown exercises the RESTRICT chains.
    const empId1 = randomUUID();
    const empId2 = randomUUID();
    await q(
      `INSERT INTO business.employments
         (tenant_id, id, employee_id, legal_entity_id, employee_number, start_date,
          status, department_id, position_id, grade_id, location_id, manager_id)
       VALUES ($1, $2, $3, $4, 'E001', '2025-01-01', 'active', $5, $6, $7, $8, $9),
              ($1, $10, $11, $4, 'E002', '2025-01-02', 'active', $5, $6, $7, $8, $3)`,
      [tenantId, empId1, e1, le1, d1, p1, g1, loc1, e2, empId2, e2],
    );
    // employee-keyed domain rows — the subject's set + the sibling's.
    await q(
      `INSERT INTO business.terminations
         (tenant_id, employment_id, termination_date, last_working_date, reason_code)
       VALUES ($1, $2, '2026-03-01', '2026-02-28', 'resignation')`,
      [tenantId, empId1],
    );
    await q(
      `INSERT INTO business.lifecycle_events
         (tenant_id, employee_id, type, effective_date)
       VALUES ($1, $2, 'hire', '2025-01-01'), ($1, $3, 'hire', '2025-01-02')`,
      [tenantId, e1, e2],
    );
    await q(
      `INSERT INTO business.delegations
         (tenant_id, delegator_id, delegate_id, scope, from_date, to_date, actor_id)
       VALUES ($1, $2, $3, 'all', '2026-01-01', '2026-12-31', $4)`,
      [tenantId, e1, e2, u2],
    );
    await q(
      `INSERT INTO business.employee_notes (tenant_id, employee_id, author_id, body)
       VALUES ($1, $2, $3, 'spec note')`,
      [tenantId, e1, u2],
    );
    await q(
      `INSERT INTO business.emergency_contacts
         (tenant_id, employee_id, name, relationship, phone)
       VALUES ($1, $2, 'Kin One', 'spouse', '+94-000')`,
      [tenantId, e1],
    );
    await q(
      `INSERT INTO business.employee_dependants
         (tenant_id, employee_id, name, relationship, date_of_birth)
       VALUES ($1, $2, 'Dep One', 'child', '2020-01-01')`,
      [tenantId, e1],
    );
    await q(
      `INSERT INTO business.skills (tenant_id, id, name) VALUES ($1, $2, 'TypeScript')`,
      [tenantId, s1],
    );
    await q(
      `INSERT INTO business.qualification_types (tenant_id, id, name)
       VALUES ($1, $2, 'BSc')`,
      [tenantId, qt1],
    );
    await q(
      `INSERT INTO business.employee_skills (tenant_id, employee_id, skill_id, level)
       VALUES ($1, $2, $3, 'advanced')`,
      [tenantId, e1, s1],
    );
    await q(
      `INSERT INTO business.compensation_records
         (tenant_id, employee_id, effective_from, amount_minor, currency_code,
          pay_frequency, reason)
       VALUES ($1, $2, '2025-01-01', 100000, 'LKR', 'monthly', 'hire'),
              ($1, $3, '2025-01-02', 90000, 'LKR', 'monthly', 'hire')`,
      [tenantId, e1, e2],
    );
    // A correction chain — the compensation_records CHECK makes supersedes_id
    // non-nullable on corrections (why the manifest can't selfNull
    // it); the row proves a whole-set delete passes the NO ACTION FK.
    await q(
      `INSERT INTO business.compensation_records
         (tenant_id, employee_id, effective_from, amount_minor, currency_code,
          pay_frequency, reason, supersedes_id)
       SELECT $1, employee_id, '2025-02-01', 110000, 'LKR', 'monthly',
              'correction', id
         FROM business.compensation_records
        WHERE tenant_id = $1 AND employee_id = $2 AND reason = 'hire'`,
      [tenantId, e1],
    );
    await q(
      `INSERT INTO business.bank_accounts
         (tenant_id, employee_id, account_holder, account_number, account_number_last4)
       VALUES ($1, $2, 'Era One', $3, '2333'),
              ($1, $4, 'Era Two', 'plain-999', '0999')`,
      [tenantId, e1, bankCipher, e2],
    );
    await q(
      `INSERT INTO business.tax_identifiers
         (tenant_id, employee_id, country, type, value)
       VALUES ($1, $2, 'LK', 'nationalId', $3),
              ($1, $4, 'LK', 'taxId', 'plain-777')`,
      [tenantId, e1, cipher, e2],
    );
    await q(
      `INSERT INTO business.addresses (tenant_id, employee_id, type, line1)
       VALUES ($1, $2, 'home', '1 Spec Way'), ($1, $3, 'home', '2 Spec Way')`,
      [tenantId, e1, e2],
    );
    // File objects + their bytes — fDoc/fQual are the subject's own,
    // fImp is import-owned (survives subject erasure, dies with tenant).
    for (const [id, name] of [
      [fDoc, "doc.bin"],
      [fQual, "qual.bin"],
      [fImp, "import.csv"],
      [fCustom, "custom.pdf"],
    ] as const) {
      await q(
        `INSERT INTO business.file_objects
           (tenant_id, id, bucket, storage_key, original_name, size_bytes, status)
         VALUES ($1, $2, 'employee-documents', $3, $4, 4, 'clean')`,
        [tenantId, id, id, name],
      );
      await storage.put({
        bucket: "employee-documents",
        key: id,
        stream: Readable.from(Buffer.from("spec")),
      });
    }
    await q(
      `INSERT INTO business.employee_qualifications
         (tenant_id, employee_id, qualification_type_id, title, attachment_file_object_id)
       VALUES ($1, $2, $3, 'BSc CS', $4)`,
      [tenantId, e1, qt1, fQual],
    );
    await q(
      `INSERT INTO business.employee_documents
         (tenant_id, employee_id, file_object_id, document_type)
       VALUES ($1, $2, $3, 'idCopy')`,
      [tenantId, e1, fDoc],
    );
    // config-engine §4.3 — a file/image custom-field value inside the
    // JSONB blob is a file reference even though no FK column carries it.
    // The collector must count this ref for subject erasure.
    await q(
      `INSERT INTO business.custom_field_definitions
         (tenant_id, id, key, target, type, label, field_group, config, active, schema_version)
       VALUES ($1, $2, 'contract_scan', 'employee', 'file', 'Contract scan', NULL, '{}'::jsonb, true, 1)`,
      [tenantId, randomUUID()],
    );
    await q(
      `UPDATE business.employees
          SET custom_fields = jsonb_build_object('contract_scan', $3::text)
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, e1, fCustom],
    );
    // Identity & access — the linked user's account set.
    await q(
      `INSERT INTO business.roles (tenant_id, id, key, name) VALUES ($1, $2, 'spec', 'Spec')`,
      [tenantId, r1],
    );
    await q(
      `INSERT INTO business.permissions (tenant_id, id, key) VALUES ($1, $2, 'spec.read')`,
      [tenantId, perm1],
    );
    await q(
      `INSERT INTO business.role_permissions (tenant_id, role_id, permission_id)
       VALUES ($1, $2, $3)`,
      [tenantId, r1, perm1],
    );
    await q(
      `INSERT INTO business.scope_groups (tenant_id, id, name) VALUES ($1, $2, 'SG')`,
      [tenantId, sg1],
    );
    await q(
      `INSERT INTO business.scope_group_members (tenant_id, scope_group_id, department_id)
       VALUES ($1, $2, $3)`,
      [tenantId, sg1, d1],
    );
    await q(
      `INSERT INTO business.user_roles
         (tenant_id, user_id, role_id, scope_type, scope_manager_id)
       VALUES ($1, $2, $3, 'scoped', $4)`,
      [tenantId, u1, r1, e1],
    );
    await q(
      `INSERT INTO business.sessions
         (tenant_id, user_id, platform_session_id, idle_expires_at, expires_at)
       VALUES ($1, $2, $3, now() + interval '1 hour', now() + interval '1 day')`,
      [tenantId, u1, randomUUID()],
    );
    await q(
      `INSERT INTO business.user_tokens (tenant_id, user_id, employee_id, type, token_hash, expires_at, status)
       VALUES ($1, $2, $3, 'invite', 'tok-hash', now() + interval '1 day', 'pending')`,
      [tenantId, u1, e1],
    );
    await q(
      `INSERT INTO business.api_keys (tenant_id, user_id, name, key_hash, created_by)
       VALUES ($1, $2, 'spec-key', 'key-hash', $3)`,
      [tenantId, uApi, u1],
    );
    await q(
      `INSERT INTO business.authentication_events (tenant_id, user_id, event_type, success)
       VALUES ($1, $2, 'tenant-entry', true)`,
      [tenantId, u1],
    );
    // Platform entities inside business — the audit row naming the
    // subject (entity) + one authored by them (actor), retained by
    // subject erasure, exported with the bundle.
    await q(
      `INSERT INTO business.audit_logs
         (tenant_id, seq, actor_type, action, timestamp, hash, actor_id, entity_id)
       VALUES ($1, 1, 'user', 'spec.seed', now(), 's-hash-1', $2, NULL),
              ($1, 2, 'user', 'spec.seed', now(), 's-hash-2', $3, $4)`,
      [tenantId, u1, u2, e1],
    );
    await q(
      `INSERT INTO business.outbox_events (tenant_id, type, payload, occurred_at)
       VALUES ($1, 'spec.event', $2::jsonb, now()),
              ($1, 'spec.other', '{}'::jsonb, now())`,
      [tenantId, JSON.stringify({ employeeId: e1 })],
    );
    await q(
      `INSERT INTO business.scheduled_jobs (tenant_id, type, payload)
       VALUES ($1, 'spec.sweep', '{}'::jsonb)`,
      [tenantId],
    );
    await q(
      `INSERT INTO business.import_jobs (tenant_id, file_object_id, mapping, actor_id, type, status)
       VALUES ($1, $2, '{}'::jsonb, $3, 'employees', 'done')`,
      [tenantId, fImp, u1],
    );
    await q(
      `INSERT INTO business.tenant_settings (tenant_id, key, value)
       VALUES ($1, 'spec.flag', '1')`,
      [tenantId],
    );
    await q(
      `INSERT INTO business.security_policies
         (tenant_id, min_password_length, required_password_classes,
          max_password_age_days)
       VALUES ($1, 12, 7, 90)`,
      [tenantId],
    );
    // ── Leave module (P3-T1) — the new subject-binding shapes:
    //    the request's attachment ref RESTRICTs its FileObject
    //    (collected pre-delete); the instance binds its subject
    //    request BY VALUE (the leave_request_subject via joins
    //    through the request rows); a task on the SUBJECT's own
    //    instance dies via the instance CASCADE; a task assigned TO
    //    the subject on the SIBLING's instance survives parked
    //    (subjectRelease NULLs assignee_employee_id, §7.3).
    await q(
      `INSERT INTO business.leave_types (tenant_id, id, code, name)
       VALUES ($1, $2, 'ANNUAL', 'Annual Leave')`,
      [tenantId, lt1],
    );
    await q(
      `INSERT INTO business.leave_policies
         (tenant_id, id, leave_type_id, name, accrual_frequency,
          accrual_rate, effective_from)
       VALUES ($1, $2, $3, 'Standard', 'yearly', 20, '2026-01-01')`,
      [tenantId, lp1, lt1],
    );
    await q(
      `INSERT INTO business.leave_entitlements
         (tenant_id, employee_id, leave_type_id, period, amount, source_policy_id)
       VALUES ($1, $2, $3, '2026-01-01', 20, $4),
              ($1, $5, $3, '2026-01-01', 20, $4)`,
      [tenantId, e1, lt1, lp1, e2],
    );
    await q(
      `INSERT INTO business.leave_balances
         (tenant_id, employee_id, leave_type_id, period, entitled)
       VALUES ($1, $2, $3, '2026-01-01', 20),
              ($1, $4, $3, '2026-01-01', 20)`,
      [tenantId, e1, lt1, e2],
    );
    await q(
      `INSERT INTO business.file_objects
         (tenant_id, id, bucket, storage_key, original_name, size_bytes, status)
       VALUES ($1, $2, 'employee-documents', $3, 'leave.pdf', 4, 'clean')`,
      [tenantId, fLeave, fLeave],
    );
    await storage.put({
      bucket: "employee-documents",
      key: fLeave,
      stream: Readable.from(Buffer.from("spec")),
    });
    // The fixture mints through the shared vocabulary constants —
    // producer and erasure-collector must agree on the SAME literals.
    // wi3/wi4 isolate the collector's two arms independently: wi3 is
    // reached ONLY through the FK (its subject_type carries the
    // drifted dotted literal the constant exists to prevent — the
    // value-ref arm can't match it), wi4 ONLY through the value ref
    // (its request's workflow_instance_id is NULL).
    await q(
      `INSERT INTO business.workflow_instances
         (tenant_id, id, type, subject_type, subject_id, requested_by, status)
       VALUES ($1, $2, '${WORKFLOW_TYPE_LEAVE_REQUEST}', '${SUBJECT_TYPE_LEAVE_REQUEST}', $3, $4, 'pending'),
              ($1, $5, '${WORKFLOW_TYPE_LEAVE_REQUEST}', '${SUBJECT_TYPE_LEAVE_REQUEST}', $6, $7, 'pending'),
              ($1, $8, '${WORKFLOW_TYPE_LEAVE_REQUEST}', '${WORKFLOW_TYPE_LEAVE_REQUEST}', $9, $4, 'pending'),
              ($1, $10, '${WORKFLOW_TYPE_LEAVE_REQUEST}', '${SUBJECT_TYPE_LEAVE_REQUEST}', $11, $4, 'pending')`,
      [tenantId, wi1, lr1, u1, wi2, lr2, u2, wi3, lr3, wi4, lr4],
    );
    await q(
      `INSERT INTO business.leave_requests
         (tenant_id, id, employee_id, leave_type_id, start_date, end_date,
          status, workflow_instance_id, attachment_file_object_id)
       VALUES ($1, $2, $3, $4, '2026-06-01', '2026-06-03',
               'submitted', $5, $6),
              ($1, $7, $8, $4, '2026-07-01', '2026-07-02',
               'submitted', $9, NULL),
              ($1, $10, $3, $4, '2026-08-01', '2026-08-02',
               'submitted', $11, NULL),
              ($1, $12, $3, $4, '2026-09-01', '2026-09-02',
               'submitted', NULL, NULL)`,
      [tenantId, lr1, e1, lt1, wi1, fLeave, lr2, e2, wi2, lr3, wi3, lr4],
    );
    await q(
      `INSERT INTO business.workflow_tasks
         (tenant_id, workflow_instance_id, sequence, kind, assignee_employee_id,
          escalated_to_employee_id)
       VALUES ($1, $2, 1, 'approval', $3, NULL),
              ($1, $4, 1, 'approval', $5, $5)`,
      // wi1's task (assigned to e2) dies via the instance cascade;
      // wi2's task (assigned + escalated to e1) survives parked — both
      // inbound employee authority pointers NULL.
      [tenantId, wi1, e2, wi2, e1],
    );
    await q(
      `INSERT INTO business.leave_adjustments
         (tenant_id, employee_id, leave_type_id, period, amount, reason)
       VALUES ($1, $2, $3, '2026-01-01', -2, 'spec correction')`,
      [tenantId, e1, lt1],
    );
    await q(
      `INSERT INTO business.notifications
         (tenant_id, user_id, type, channel, payload)
       VALUES ($1, $2, 'leave.requested', 'inapp', '{}'::jsonb),
              ($1, $3, 'leave.requested', 'inapp', '{}'::jsonb)`,
      [tenantId, u1, u2],
    );
    await q(
      `INSERT INTO business.notification_preferences
         (tenant_id, user_id, category, channel, enabled)
       VALUES ($1, $2, 'leave', 'inapp', true)`,
      [tenantId, u1],
    );
    await q(
      `INSERT INTO business.notification_templates
         (tenant_id, key, channel, locale, body)
       VALUES ($1, 'leave.requested', 'inapp', 'en', 'spec body')`,
      [tenantId],
    );
    // Three edit locks: on the subject's record, held BY the subject on
    // someone else's, and one that is neither.
    await q(
      `INSERT INTO business.record_locks
         (tenant_id, record_type, record_id, holder_id)
       VALUES ($1, 'spec.record', $2, $5), ($1, 'spec.record', $3, $4),
              ($1, 'spec.other', $3, $5)`,
      [tenantId, e1, e2, u1, u2],
    );
    // workflow-reporting §14.1 [DECIDED] — report artifacts are multi-
    // subject derived data, not row-addressable: subject erasure purges
    // ALL of the tenant's artifact files while the execution metadata
    // rows stay. One execution is requested by the subject, one by the
    // sibling — the purge is broad either way, so both artifacts die.
    await q(
      `INSERT INTO business.report_definitions
         (tenant_id, id, key, version, schema_version, status, name, data_source, definition)
       VALUES ($1, $2, 'era-report', 1, 1, 'published', 'Era Report', 'employee', '{}'::jsonb)`,
      [tenantId, rd1],
    );
    for (const [execId, requester, fileId] of [
      [rxSub, u1, fRepSub],
      [rxSib, u2, fRepSib],
    ] as const) {
      await q(
        `INSERT INTO business.file_objects
           (tenant_id, id, bucket, storage_key, original_name, size_bytes, status)
         VALUES ($1, $2, 'report-artifacts', $3, 'era-report-v1.csv', 4, 'clean')`,
        [tenantId, fileId, fileId],
      );
      await storage.put({
        bucket: "report-artifacts",
        key: fileId,
        stream: Readable.from(Buffer.from("spec")),
      });
      await q(
        `INSERT INTO business.report_executions
           (tenant_id, id, report_definition_id, report_version, requested_by,
            status, row_count, byte_size, file_object_id, completed_at)
         VALUES ($1, $2, $3, 1, $4, 'completed', 2, 4, $5, now())`,
        [tenantId, execId, rd1, requester, fileId],
      );
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK");
    throw e;
  }

  // Catalog-side tenant rows (platform-global schema — no RLS).
  await q(
    `INSERT INTO catalog.tenant_memberships
       (platform_user_id, tenant_id, business_user_id, status)
     VALUES ($1, $2, $3, 'active'), ($4, $2, $5, 'active')`,
    [acct1, tenantId, u1, acct2, u2],
  );
  await q(
    `INSERT INTO catalog.account_auth_events
       (platform_user_id, email_attempted, event_type, success, failure_reason)
     VALUES ($1, NULL, 'login', true, NULL),
            (NULL, $2, 'login', false, 'unknown-account')`,
    [acct1, `e1@${seedSlug}.invalid`],
  );
  await q(
    `INSERT INTO catalog.entitlements (tenant_id, plan_code) VALUES ($1, 'free')`,
    [tenantId],
  );
  await q(
    `INSERT INTO catalog.usage_records (tenant_id, period, metric, value)
     VALUES ($1, '2026-01', 'employees', 2)`,
    [tenantId],
  );
  await q(
    `INSERT INTO catalog.provisioning_jobs (tenant_id, step, status)
     VALUES ($1, 'insertTenant', 'done')`,
    [tenantId],
  );

  const tenant = (await findTenantForErasure(client, seedSlug))!;
  return {
    tenant,
    userId1: u1,
    userId2: u2,
    accountId1: acct1,
    accountId2: acct2,
    employeeId1: e1,
    employeeId2: e2,
    departmentId: d1,
    fileIds: {
      doc: fDoc,
      qual: fQual,
      imp: fImp,
      leave: fLeave,
      custom: fCustom,
    },
    workflowInstanceIds: {
      bound: wi1,
      sibling: wi2,
      armFk: wi3,
      armValue: wi4,
    },
    reportExecutions: { subject: rxSub, sibling: rxSib },
    reportArtifactIds: { subject: fRepSub, sibling: fRepSib },
    dekCipher: cipher,
  };
}

/**
 * Minimal tenant with one production-written, hash-valid business audit
 * row. Unlike the arc's fixture rows above (which exist to exercise the
 * erasure walk, not chain validity), this chain must verify both before
 * and after the tenant-erasure routing regression path is exercised.
 */
async function seedAuditVerificationTenant(
  auditSlug: string,
): Promise<ErasureTenant> {
  const tenantId = randomUUID();
  await q(
    `INSERT INTO catalog.tenants (id, slug, name, status, region, plan_code)
     VALUES ($1, $2, 'Audit Erasure Spec', 'active', 'dev', 'free')`,
    [tenantId, auditSlug],
  );
  await tenantContext.run(
    {
      tenantId: tenantId as TenantId,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "job",
    },
    () => seedSystemPrincipalFixture(authRepo),
  );
  await businessAudit.recordFor(tenantId, {
    action: "spec.audit-erasure.seed",
    actorType: "system_job",
    entityType: "tenant",
    entityId: tenantId,
  });
  return {
    id: tenantId,
    slug: auditSlug,
    name: "Audit Erasure Spec",
    status: "active",
    deletedAt: null,
  };
}

const EMPLOYEE_KEYED = [
  "addresses",
  "bank_accounts",
  "compensation_records",
  "emergency_contacts",
  "employee_dependants",
  "employee_documents",
  "employee_notes",
  "employee_qualifications",
  "employee_skills",
  "lifecycle_events",
  // P3-T1 — the leave module's employee_id-keyed set (the append-only
  // grants hold for app_runtime, never for the owner-tier walk).
  "leave_adjustments",
  "leave_balances",
  "leave_entitlements",
  "leave_requests",
] as const;

describe("cond-12 erasure arc (P2-T14)", () => {
  let seed: Seed;
  let subject: ErasureSubject;

  beforeAll(async () => {
    if (!DB) return;
    storageRoot = mkdtempSync(join(tmpdir(), "era-files-"));
    // The spec owns the storage root — set BEFORE the AppModule import
    // freezes env (same ordering law as erase.ts's JOBS_RUNNER pin).
    process.env.FILE_STORAGE_ROOT = storageRoot;
    process.env.JOBS_RUNNER_ENABLED ??= "false";
    const { AppModule } = await import("./app.module.js");
    app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    });
    dek = app.get(TenantDekService);
    storage = app.get<StorageProvider>(STORAGE_PROVIDER);
    audit = app.get(PlatformAuditWriter);
    businessAudit = app.get(AuditWriter);
    authRepo = app.get(AuthRepository);
    tenantContext = app.get(TenantContext);
    client = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
    // Self-heal: a prior run killed mid-guard-test leaves spec_orphan
    // behind, and the manifest guard would then reject every erasure
    // on this DB — drop the residue before seeding (same sweep
    // convention as the catalog specs' stale-tenant cleanup).
    await client.query("DROP TABLE IF EXISTS business.spec_orphan");
    seed = await seedScratchTenant();
  }, TEST_TIMEOUT);

  afterAll(async () => {
    if (client !== undefined) await deleteAccountFixtures(client, accountIds);
    await client?.end();
    await app?.close();
    if (storageRoot !== "") {
      rmSync(storageRoot, { recursive: true, force: true });
    }
  });

  envIt(
    "export returns the subject's rows — sealed in the engine, decrypted by the operator path",
    async () => {
      subject = (await resolveEraseSubject(
        client,
        seed.tenant.id,
        seed.employeeId1,
      ))!;
      expect(subject.userId).toBe(seed.userId1);

      const rows = await exportSubjectRows(client, seed.tenant.id, subject);
      // The subject's own rows land; sibling rows never do.
      expect(rows.business["business.employees"]).toHaveLength(1);
      expect(rows.business["business.employees"]?.[0]?.["id"]).toBe(
        seed.employeeId1,
      );
      expect(rows.business["business.users"]?.[0]?.["id"]).toBe(seed.userId1);
      expect(rows.business["business.tax_identifiers"]).toHaveLength(1);
      expect(rows.business["business.file_objects"]).toHaveLength(4);
      // P3-T1 — the bound workflow instances export through
      // leave_request_subject: BOTH collector arms proven — the
      // FK-arm-only instance (drifted subject_type) and the
      // value-ref-arm-only instance (NULL back-pointer) land with the
      // both-arms row. The request set lands too (attachment carrier
      // included).
      const exportedWi = (rows.business["business.workflow_instances"] ?? [])
        .map((r) => r["id"])
        .sort();
      expect(exportedWi).toEqual(
        [
          seed.workflowInstanceIds.bound,
          seed.workflowInstanceIds.armFk,
          seed.workflowInstanceIds.armValue,
        ].sort(),
      );
      // Its task rides the bundle — the decision record OF the
      // subject's request (assignee is the sibling; the sibling's
      // instance's task — assigned TO the subject — stays out: the
      // requester's data).
      expect(rows.business["business.workflow_tasks"]).toHaveLength(1);
      expect(
        rows.business["business.workflow_tasks"]?.[0]?.["workflow_instance_id"],
      ).toBe(seed.workflowInstanceIds.bound);
      expect(
        rows.business["business.workflow_tasks"]?.[0]?.["assignee_employee_id"],
      ).toBe(seed.employeeId2);
      expect(rows.business["business.leave_requests"]).toHaveLength(3);
      // Sealed at the engine boundary — the api layer decrypts.
      const tax = rows.business["business.tax_identifiers"]?.[0]?.["value"];
      expect(String(tax)).toMatch(/^dek1\./);
      const plain = await dek.decryptField({
        tenantId: seed.tenant.id,
        field: "tax_identifiers.value",
        ciphertext: String(tax),
      });
      expect(plain).toBe("SPEC-TIN-9901");
      // The subject's audit rows export even though erasure retains them.
      expect(
        rows.business["business.audit_logs"]?.length,
      ).toBeGreaterThanOrEqual(2);
      expect(rows.catalog["catalog.tenant_memberships"]).toHaveLength(1);
      // The sibling's import job (actor u2? no — u1's job) exports via actor.
      expect(rows.business["business.import_jobs"]).toHaveLength(1);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "subject erasure is FK-complete — the subject's rows die, the sibling's survive, the chain is retained",
    async () => {
      const result = await eraseSubjectRows(client, seed.tenant.id, subject);
      const t = seed.tenant.id;
      // Every employeeId-keyed row for the subject is gone.
      for (const table of EMPLOYEE_KEYED) {
        expect(
          await count(
            t,
            `business.${table}`,
            "tenant_id=$1 AND employee_id=$2",
            [t, seed.employeeId1],
          ),
          `${table} still holds subject rows`,
        ).toBe(0);
      }
      // The subject's employee row is gone; the linked principal is
      // ANONYMISED, never deleted (adr/0009) — every actor FK elsewhere
      // still resolves to it.
      expect(
        await count(t, "business.employees", "tenant_id=$1 AND id=$2", [
          t,
          seed.employeeId1,
        ]),
      ).toBe(0);
      expect(
        await count(t, "business.users", "tenant_id=$1 AND id=$2", [
          t,
          seed.userId1,
        ]),
      ).toBe(1);
      const principal = await sel<{
        email: string | null;
        normalized_email: string | null;
        display_name: string;
        status: string;
        platform_user_id: string | null;
        is_visible: boolean;
        updated_by: string | null;
      }>(
        t,
        `SELECT email, normalized_email, display_name, status,
                platform_user_id, is_visible, updated_by
           FROM business.users
          WHERE tenant_id=$1 AND id=$2`,
        [t, seed.userId1],
      );
      expect(principal).toHaveLength(1);
      expect(principal[0]).toMatchObject({
        email: null,
        normalized_email: null,
        display_name: "Erased principal",
        status: "revoked",
        platform_user_id: null,
        is_visible: false,
        updated_by: SYSTEM_PRINCIPAL_ID,
      });
      expect(result.deleted["business.users"] ?? 0).toBe(0);
      expect(result.retained["business.users"]).toBe(1);
      // The principal held no credential (adr/0008) — the Account keeps
      // its own until the separate Account-erasure path runs.
      const account = await client.query<{
        status: string;
        password_hash: string | null;
      }>(
        `SELECT status, password_hash FROM catalog.platform_users WHERE id = $1`,
        [seed.accountId1],
      );
      expect(account.rows[0]).toEqual({
        status: "active",
        password_hash: "spec-account-hash",
      });
      for (const table of [
        "sessions",
        "user_tokens",
        "authentication_events",
        "user_roles",
      ] as const) {
        expect(
          await count(t, `business.${table}`, "tenant_id=$1 AND user_id=$2", [
            t,
            seed.userId1,
          ]),
          `${table} still holds the subject's user rows`,
        ).toBe(0);
      }
      // API keys belong to their api_user principal, not the human
      // operator who created them (adr/0009) — subject erasure leaves
      // the key row, and its created_by actor pointer remains FK-valid
      // against the anonymised principal.
      expect(
        await count(t, "business.api_keys", "tenant_id=$1 AND created_by=$2", [
          t,
          seed.userId1,
        ]),
      ).toBe(1);
      expect(
        await count(t, "business.import_jobs", "tenant_id=$1 AND actor_id=$2", [
          t,
          seed.userId1,
        ]),
      ).toBe(0);
      // The locks on and by the subject die; the unrelated one survives.
      expect(
        await sel(
          t,
          `SELECT record_type FROM business.record_locks WHERE tenant_id=$1`,
          [t],
        ),
      ).toEqual([{ record_type: "spec.other" }]);
      // Outbox rows naming the subject die; the other event survives.
      expect(
        await count(
          t,
          "business.outbox_events",
          "tenant_id=$1 AND payload->>'employeeId'=$2",
          [t, seed.employeeId1],
        ),
      ).toBe(0);
      expect(
        await count(t, "business.outbox_events", "tenant_id=$1", [t]),
      ).toBe(1);
      // Delegations either side of the pair die.
      expect(
        await count(
          t,
          "business.delegations",
          "tenant_id=$1 AND (delegator_id=$2 OR delegate_id=$2)",
          [t, seed.employeeId1],
        ),
      ).toBe(0);
      // ── The leave/workflow binding (P3-T1) ──────────────────────
      // The subject's bound instances died through their requests
      // (the leave_request_subject via — tasks cascaded with it) —
      // EACH collector arm proven on its own fixture: armFk was
      // reachable only via leave_requests.workflow_instance_id (its
      // subject_type is the drifted dotted literal), armValue only
      // via subject_type/subject_id (its request holds no back-
      // pointer). The sibling's instance survives — and the task the
      // SUBJECT was assigned on it parked (subjectRelease NULL'd the
      // assignee).
      for (const wi of [
        seed.workflowInstanceIds.bound,
        seed.workflowInstanceIds.armFk,
        seed.workflowInstanceIds.armValue,
      ]) {
        expect(
          await count(
            t,
            "business.workflow_instances",
            "tenant_id=$1 AND id=$2",
            [t, wi],
          ),
          `bound workflow instance ${wi} survived`,
        ).toBe(0);
      }
      expect(
        await count(
          t,
          "business.workflow_instances",
          "tenant_id=$1 AND id=$2",
          [t, seed.workflowInstanceIds.sibling],
        ),
      ).toBe(1);
      expect(
        await count(
          t,
          "business.workflow_tasks",
          "tenant_id=$1 AND workflow_instance_id=$2",
          [t, seed.workflowInstanceIds.bound],
        ),
      ).toBe(0);
      const parked = await sel<{
        assignee_employee_id: string | null;
        escalated_to_employee_id: string | null;
      }>(
        t,
        `SELECT assignee_employee_id, escalated_to_employee_id
           FROM business.workflow_tasks
          WHERE tenant_id=$1 AND workflow_instance_id=$2`,
        [t, seed.workflowInstanceIds.sibling],
      );
      expect(parked).toHaveLength(1);
      expect(parked[0]?.assignee_employee_id).toBeNull();
      expect(parked[0]?.escalated_to_employee_id).toBeNull();
      // The linked user's notification rows die; the sibling's survive.
      expect(
        await count(
          t,
          "business.notifications",
          "tenant_id=$1 AND user_id=$2",
          [t, seed.userId1],
        ),
      ).toBe(0);
      expect(
        await count(
          t,
          "business.notification_preferences",
          "tenant_id=$1 AND user_id=$2",
          [t, seed.userId1],
        ),
      ).toBe(0);
      // The subject's file rows die; the import-owned file survives.
      expect(
        await count(
          t,
          "business.file_objects",
          "tenant_id=$1 AND id = ANY($2)",
          [
            t,
            [
              seed.fileIds.doc,
              seed.fileIds.qual,
              seed.fileIds.leave,
              seed.fileIds.custom,
            ],
          ],
        ),
      ).toBe(0);
      expect(
        await count(t, "business.file_objects", "tenant_id=$1 AND id=$2", [
          t,
          seed.fileIds.imp,
        ]),
      ).toBe(1);
      // workflow-reporting §14.1 [DECIDED] — the broad artifact purge:
      // BOTH report artifact file rows die (the sibling's too — CSVs are
      // multi-subject derived data, not row-addressable), the execution
      // linkage NULLs, and the execution metadata rows are RETAINED.
      expect(
        await count(t, "business.file_objects", "tenant_id=$1 AND id=$2", [
          t,
          seed.reportArtifactIds.subject,
        ]),
      ).toBe(0);
      expect(
        await count(t, "business.file_objects", "tenant_id=$1 AND id=$2", [
          t,
          seed.reportArtifactIds.sibling,
        ]),
      ).toBe(0);
      for (const execId of [
        seed.reportExecutions.subject,
        seed.reportExecutions.sibling,
      ]) {
        const execRow = await sel<{
          status: string;
          file_object_id: string | null;
          row_count: string | null;
        }>(
          t,
          `SELECT status, file_object_id, row_count
             FROM business.report_executions
            WHERE tenant_id=$1 AND id=$2`,
          [t, execId],
        );
        expect(execRow).toHaveLength(1);
        expect(execRow[0]?.status).toBe("completed");
        expect(execRow[0]?.file_object_id).toBeNull();
        expect(execRow[0]?.row_count).toBe("2");
      }
      // The artifact bytes joined the post-commit sweep — the refs are
      // in the returned deletion list.
      expect(result.fileRefs.map((f) => f.id)).toContain(
        seed.reportArtifactIds.subject,
      );
      expect(result.fileRefs.map((f) => f.id)).toContain(
        seed.reportArtifactIds.sibling,
      );
      // The report definition is tenant configuration — untouched by
      // subject erasure.
      expect(
        await count(t, "business.report_definitions", "tenant_id=$1", [t]),
      ).toBe(1);
      // The membership index row dies (anonymised principals have no
      // row); the sibling's survives.
      expect(
        await count(
          t,
          "catalog.tenant_memberships",
          "tenant_id=$1 AND business_user_id=$2",
          [t, seed.userId1],
        ),
      ).toBe(0);
      expect(
        await count(
          t,
          "catalog.tenant_memberships",
          "tenant_id=$1 AND business_user_id=$2",
          [t, seed.userId2],
        ),
      ).toBe(1);
      // ── The sibling is untouched ─────────────────────────────────
      expect(
        await count(t, "business.employees", "tenant_id=$1 AND id=$2", [
          t,
          seed.employeeId2,
        ]),
      ).toBe(1);
      expect(
        await count(t, "business.users", "tenant_id=$1 AND id=$2", [
          t,
          seed.userId2,
        ]),
      ).toBe(1);
      for (const table of [
        "compensation_records",
        "bank_accounts",
        "tax_identifiers",
        "addresses",
        "employments",
        "leave_entitlements",
        "leave_balances",
        "leave_requests",
      ] as const) {
        expect(
          await count(
            t,
            `business.${table}`,
            "tenant_id=$1 AND employee_id=$2",
            [t, seed.employeeId2],
          ),
          `sibling lost ${table} rows`,
        ).toBe(1);
      }
      // Pointer release — the sibling's inbound refs to the subject NULL.
      const mgr = await sel<{ manager_id: string | null }>(
        t,
        `SELECT manager_id FROM business.employees
          WHERE tenant_id=$1 AND id=$2`,
        [t, seed.employeeId2],
      );
      expect(mgr[0]?.manager_id).toBeNull();
      const dept = await sel<{ manager_id: string | null }>(
        t,
        `SELECT manager_id FROM business.departments
          WHERE tenant_id=$1 AND id=$2`,
        [t, seed.departmentId],
      );
      expect(dept[0]?.manager_id).toBeNull();
      // ── The chain is retained (leave-append-only) ────────────────
      expect(result.retained["business.audit_logs"]).toBe(2);
      expect(await count(t, "business.audit_logs", "tenant_id=$1", [t])).toBe(
        2,
      );
      expect(
        await count(
          t,
          "business.audit_logs",
          `tenant_id=$1 AND actor_id=$2 AND EXISTS (
             SELECT 1 FROM business.users u
              WHERE u.tenant_id=$1 AND u.id=$2)`,
          [t, seed.userId1],
        ),
      ).toBe(1);
      // ── The DEK survives — the sibling's ciphertext still opens ──
      const sibCipher = (
        await sel<{ value: string }>(
          t,
          `SELECT value FROM business.tax_identifiers
            WHERE tenant_id=$1 AND employee_id=$2`,
          [t, seed.employeeId2],
        )
      )[0]?.value;
      expect(sibCipher).toBe("plain-777");
      const stillSealed = (
        await sel<{ account_number: string }>(
          t,
          `SELECT account_number FROM business.bank_accounts
            WHERE tenant_id=$1 AND employee_id=$2`,
          [t, seed.employeeId2],
        )
      )[0]?.account_number;
      expect(stillSealed).toBe("plain-999");
      expect(result.fileRefs.map((f) => f.id).sort()).toEqual(
        [
          seed.fileIds.doc,
          seed.fileIds.qual,
          seed.fileIds.leave,
          seed.fileIds.custom,
          // §14.1's broad purge refs ride the same sweep list.
          seed.reportArtifactIds.subject,
          seed.reportArtifactIds.sibling,
        ].sort(),
      );
      // The operator-side audit seam erase.ts uses — the destructive
      // verb lands on the GLOBAL platform chain (14 §6).
      await audit.record({
        action: "tenant.erase.subject",
        actorType: "system_job",
        entityType: "tenant",
        entityId: seed.tenant.id,
        newValues: {
          tenantId: seed.tenant.id,
          slug,
          subject: { employeeId: seed.employeeId1, userId: seed.userId1 },
          deleted: result.deleted,
        },
        userAgent: "erase.integration.spec",
      });
    },
    TEST_TIMEOUT,
  );

  envIt(
    "Account erasure (adr/0008): refused while a live principal binds the Account; a tombstone that scrubs credentials once the principal is anonymised",
    async () => {
      // acct2 still holds u2 (active) — the precondition refuses (03 §11).
      await expect(
        eraseAccountRows(client, seed.accountId2),
      ).rejects.toBeInstanceOf(AccountErasurePreconditionError);

      // acct1's principal was anonymised by the subject leg → allowed.
      // Give the Account one row in every account-owned child first.
      const a = seed.accountId1;
      await q(
        `INSERT INTO catalog.platform_sessions
           (platform_user_id, refresh_token_hash, auth_method, expires_at)
         VALUES ($1, $2, 'password', now() + interval '1 day')`,
        [a, `era-${randomUUID()}`],
      );
      await q(
        `INSERT INTO catalog.account_tokens
           (platform_user_id, type, target_email, token_hash, expires_at, status)
         VALUES ($1, 'passwordReset', $2, $3, now() + interval '1 hour', 'pending')`,
        [a, `e1@${slug}.invalid`, `era-${randomUUID()}`],
      );
      await q(
        `INSERT INTO catalog.account_password_history (platform_user_id, password_hash)
         VALUES ($1, 'older-hash')`,
        [a],
      );
      await q(
        `INSERT INTO catalog.mfa_recovery_codes (platform_user_id, code_hash)
         VALUES ($1, 'code-hash')`,
        [a],
      );
      await q(
        `INSERT INTO catalog.user_identities (platform_user_id, provider, subject)
         VALUES ($1, 'oidc', $2)`,
        [a, `era-${randomUUID()}`],
      );
      await q(
        `INSERT INTO catalog.platform_operator_grants (platform_user_id, role)
         VALUES ($1, 'support')`,
        [a],
      );
      // The UX preference is account state too: prove the tombstone scrub
      // clears a non-null value rather than relying on the column default.
      await q(
        `UPDATE catalog.platform_users SET default_tenant_id = $2 WHERE id = $1`,
        [a, seed.tenant.id],
      );

      const result = await eraseAccountRows(client, a);
      const account = await client.query<Record<string, unknown>>(
        `SELECT status, display_name, password_hash, password_profile_length,
                password_profile_classes, totp_secret, default_tenant_id,
                mfa_enabled
           FROM catalog.platform_users WHERE id = $1`,
        [a],
      );
      // Tombstone — the row survives (retained auth events keep a valid
      // reference), every credential is gone.
      expect(account.rows[0]).toEqual({
        status: "deleted",
        display_name: "Erased account",
        password_hash: null,
        password_profile_length: null,
        password_profile_classes: null,
        totp_secret: null,
        default_tenant_id: null,
        mfa_enabled: false,
      });
      expect(result.retained["catalog.platform_users"]).toBe(1);
      for (const table of [
        "account_emails",
        "account_tokens",
        "account_password_history",
        "mfa_recovery_codes",
        "user_identities",
        "platform_sessions",
        "platform_operator_grants",
        "tenant_memberships",
      ]) {
        const n = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM catalog.${table} WHERE platform_user_id = $1`,
          [a],
        );
        expect(n.rows[0]?.n, `catalog.${table} survived`).toBe(0);
      }
      // Auth telemetry is retained, its free-text identity scrubbed —
      // including the MISS that recorded the Account's address.
      const scrubbed = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM catalog.account_auth_events
          WHERE email_attempted = $1`,
        [`e1@${slug}.invalid`],
      );
      expect(scrubbed.rows[0]?.n).toBe(0);
      const kept = await client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM catalog.account_auth_events
          WHERE platform_user_id = $1`,
        [a],
      );
      expect(kept.rows[0]?.n).toBe(1);
      // The tenant principal stays anonymised (never deleted); acct2 and
      // its principal are untouched.
      const sibling = await client.query<{ status: string }>(
        `SELECT status FROM catalog.platform_users WHERE id = $1`,
        [seed.accountId2],
      );
      expect(sibling.rows[0]?.status).toBe("active");
    },
    TEST_TIMEOUT,
  );

  envIt(
    "a table the manifest doesn't know refuses the walk — the version-skew guard fails loud, never silent-skip",
    async () => {
      // An older binary's manifest predates newer tables — without the
      // pre-flight it would report success while rows it never heard
      // of survive (the finding the guard exists to bound). A bare
      // business-schema table stands in for "schema newer than
      // binary": both export and erase must refuse naming it, and the
      // refusal rolls back cleanly so the suite's own teardown still
      // runs afterwards.
      await client.query(
        `CREATE TABLE business.spec_orphan (
           tenant_id uuid NOT NULL, id uuid NOT NULL,
           PRIMARY KEY (tenant_id, id))`,
      );
      try {
        await expect(exportTenantRows(client, seed.tenant)).rejects.toThrow(
          /spec_orphan/,
        );
        await expect(eraseTenantRows(client, seed.tenant)).rejects.toThrow(
          /spec_orphan/,
        );
      } finally {
        await client.query("DROP TABLE business.spec_orphan");
      }
    },
    TEST_TIMEOUT,
  );

  envIt(
    "tenant erasure exports first (engine surface), deletes all tenant rows, tombstones, then the DEK shreds",
    async () => {
      const t = seed.tenant.id;
      // The tenant-scoped export — every delete table enumerated, the
      // catalog set included, tenant_deks as metadata (no key material).
      const exported = await exportTenantRows(client, seed.tenant);
      expect(exported.business["business.employees"]).toHaveLength(1);
      expect(exported.catalog["catalog.tenants"]?.[0]?.["slug"]).toBe(slug);
      expect(exported.catalog["catalog.tenant_memberships"]).toHaveLength(1);
      expect(exported.catalog["catalog.entitlements"]).toHaveLength(1);
      expect(exported.catalog["catalog.provisioning_jobs"]).toHaveLength(1);
      const dekRow = exported.catalog["catalog.tenant_deks"]?.[0];
      expect(dekRow).toBeDefined();
      expect(dekRow).not.toHaveProperty("wrapped_dek");
      // The remaining bank row exports sealed; the artifact path
      // decrypts (proved in the subject leg).
      expect(
        String(
          exported.business["business.bank_accounts"]?.[0]?.["account_number"],
        ),
      ).toBe("plain-999");

      const result = await eraseTenantRows(client, seed.tenant);
      expect(result.fileRefs.map((f) => f.id).sort()).toEqual(
        [seed.fileIds.imp].sort(),
      );
      // Every business table is empty for the tenant.
      const leftover: string[] = [];
      for (const entry of Object.keys(result.deleted).filter((k) =>
        k.startsWith("business."),
      )) {
        const n = await count(t, entry, "tenant_id=$1", [t]);
        if (n > 0) leftover.push(`${entry}=${n}`);
      }
      expect(leftover, `tenant rows survived: ${leftover.join(", ")}`).toEqual(
        [],
      );
      for (const table of [
        "tenant_memberships",
        "entitlements",
        "usage_records",
        "provisioning_jobs",
      ] as const) {
        expect(
          await count(t, `catalog.${table}`, "tenant_id=$1", [t]),
          `catalog.${table} survived`,
        ).toBe(0);
      }
      // Tombstone — the CHECK's terminal vocabulary.
      const tomb = await client.query<{
        status: string;
        deleted_at: Date | null;
      }>(`SELECT status, deleted_at FROM catalog.tenants WHERE id=$1`, [t]);
      expect(tomb.rows[0]?.status).toBe("deleting");
      expect(tomb.rows[0]?.deleted_at).not.toBeNull();

      // Crypto-shred via the service — the card-named contract.
      const shredded = await dek.shred(t);
      expect(shredded).toBeGreaterThanOrEqual(1);
      expect(await count(t, "catalog.tenant_deks", "tenant_id=$1", [t])).toBe(
        0,
      );
      // The platform chain is exempt — the erasure's own proof lives:
      // the shred's row (entity = the tenant) + the subject leg's
      // tenant.erase.subject row.
      expect(
        await count(t, "catalog.platform_audit_logs", "entity_id=$1", [t]),
      ).toBeGreaterThanOrEqual(1);
      // Post-shred ciphertext is dead — not "rows gone", UNREADABLE.
      await expect(
        dek.decryptField({
          tenantId: t,
          field: "tax_identifiers.value",
          ciphertext: seed.dekCipher,
        }),
      ).rejects.toThrow(DekNotFoundError);
      // Byte delete through the provider — the local root loses the file.
      for (const ref of result.fileRefs) {
        await storage.delete({ bucket: ref.bucket, key: ref.storageKey });
        await expect(
          storage.get({ bucket: ref.bucket, key: ref.storageKey }),
        ).rejects.toThrow();
      }
      // The DEK lifecycle landed on the platform chain (14 §6).
      const actions = await client.query<{ action: string }>(
        `SELECT action FROM catalog.platform_audit_logs
          WHERE action LIKE 'tenant.dek.%' ORDER BY seq`,
      );
      const names = actions.rows.map((r) => r.action);
      expect(names).toContain("tenant.dek.ensure");
      expect(names).toContain("tenant.dek.shred");
      const eraseRows = await client.query<{ action: string }>(
        `SELECT action FROM catalog.platform_audit_logs
          WHERE action = 'tenant.erase.subject'`,
      );
      expect(eraseRows.rows.length).toBeGreaterThanOrEqual(1);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "audit verification survives tenant erasure — single-tenant and whole-deployment forms keep reporting",
    async () => {
      const erased = await seedAuditVerificationTenant(
        `era-audit-e-${randomUUID().slice(0, 8)}`,
      );
      const live = await seedAuditVerificationTenant(
        `era-audit-l-${randomUUID().slice(0, 8)}`,
      );
      try {
        // Both fixture chains are valid while the tenants are live — the
        // post-erasure assertions below are therefore about routing, not
        // about pre-existing divergence.
        const erasedBefore = await businessAudit.verifyFor(erased.id);
        const liveBefore = await businessAudit.verifyFor(live.id);
        expect(erasedBefore.rows).toBe(1);
        expect(liveBefore.rows).toBe(1);
        expect(erasedBefore.ok).toBe(true);
        expect(liveBefore.ok).toBe(true);

        // The production erase order: commit the quiescing tombstone,
        // then walk/delete the tenant rows. Tenant-scope audit rows are
        // deleted by the erasure manifest, so the tombstoned chain is an
        // empty valid chain — but verification must still route and report
        // it instead of failing placement before any result is printed.
        await tombstoneTenant(client, erased);
        const erasure = await eraseTenantRows(client, erased);
        expect(erasure.deleted["business.audit_logs"]).toBe(1);

        const single = await audit.verifyTenant(erased.id);
        expect(single.ok).toBe(true);
        expect(single.rows).toBe(0);

        // The tombstone-aware seam is not a fallback for absent placement:
        // an id with no catalog row at all still fails closed rather than
        // verifying an implicit default-cluster chain.
        await expect(audit.verifyTenant(randomUUID())).rejects.toThrow(
          /placement is missing/,
        );

        const all = await audit.verifyAll();
        expect(all.platform.ok).toBe(true);
        const erasedResult = all.tenants.find((t) => t.tenantId === erased.id);
        const liveResult = all.tenants.find((t) => t.tenantId === live.id);
        expect(erasedResult?.result.ok).toBe(true);
        expect(erasedResult?.result.rows).toBe(0);
        expect(liveResult?.result.ok).toBe(true);
        expect(liveResult?.result.rows).toBe(1);
      } finally {
        // Retire both fixture tenants even when an assertion fails. The
        // erasure walk is idempotent; the final catalog hard-delete is
        // fixture teardown only (the product posture keeps tombstones).
        for (const fixture of [live, erased]) {
          try {
            await eraseTenantRows(client, fixture);
          } catch {
            // cleanup only — never mask the spec's own failure
          }
          try {
            await q(`DELETE FROM catalog.tenants WHERE id = $1`, [fixture.id]);
          } catch {
            // cleanup only — never mask the spec's own failure
          }
        }
      }
    },
    TEST_TIMEOUT,
  );

  envIt(
    "rewrapStaleDeks lands tenant.dek.rewrap audit rows + restores the stamp",
    async () => {
      // A second scratch tenant: a live DEK stamped with a stale kek_id
      // is the sweep's worklist shape.
      const t2 = randomUUID();
      await q(
        `INSERT INTO catalog.tenants (id, slug, name, status, region, plan_code)
         VALUES ($1, $2, 'Rewrap Spec', 'active', 'dev', 'free')`,
        [t2, `rew-${randomUUID().slice(0, 8)}`],
      );
      await dek.ensureDek(t2);
      await q(
        `UPDATE catalog.tenant_deks SET kek_id='spec-previous-kek'
          WHERE tenant_id=$1`,
        [t2],
      );
      const rewrapped = await dek.rewrapStaleDeks();
      expect(rewrapped).toBeGreaterThanOrEqual(1);
      const row = await client.query<{ kek_id: string }>(
        `SELECT kek_id FROM catalog.tenant_deks WHERE tenant_id=$1`,
        [t2],
      );
      expect(row.rows[0]?.kek_id).not.toBe("spec-previous-kek");
      const auditRows = await client.query<{ action: string }>(
        `SELECT action FROM catalog.platform_audit_logs
          WHERE action='tenant.dek.rewrap'`,
      );
      expect(auditRows.rows.length).toBeGreaterThanOrEqual(1);
      // Cleanup — the extra tenant dies by the same path.
      const t2ref = (
        await client.query<ErasureTenant>(
          `SELECT id, slug, name, status, deleted_at::text AS "deletedAt"
             FROM catalog.tenants WHERE id=$1`,
          [t2],
        )
      ).rows[0]!;
      await eraseTenantRows(client, t2ref);
      await dek.shred(t2);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "posture intact — the manifest teardown trips no drift",
    async () => {
      const { inspectPosture, diffPosture, loadCoverageConfig } =
        await import("@myofficehrm/db-business");
      const posture = await inspectPosture(client);
      const drifts = diffPosture(posture, loadCoverageConfig());
      expect(drifts.map((d) => `${d.kind}:${d.object}`)).toEqual([]);
    },
    TEST_TIMEOUT,
  );

  envIt(
    "the CLI surface — `erase export` resolves flags + env, mints the report + artifact",
    async () => {
      // The arc above exercised the ENGINE directly; this drives the
      // real operator surface — arg parsing, the DSN env chain, the
      // Nest boot, the artifact write — on its own seeded tenant (the
      // arc's tenant is already tombstoned).
      const cliSlug = `era-cli-${randomUUID().slice(0, 8)}`;
      await seedScratchTenant(cliSlug);
      const outDir = mkdtempSync(join(tmpdir(), "era-cli-"));
      // Cleanup lives in finally: a failed export or a failed
      // assertion must not leave the tenant active with file rows
      // pointing into the removed storage root.
      try {
        const tsxCli = createRequire(import.meta.url).resolve("tsx/cli");
        const run = spawnSync(
          process.execPath,
          [
            tsxCli,
            "src/erase.ts",
            "export",
            "--tenant",
            cliSlug,
            "--out",
            outDir,
          ],
          {
            cwd: fileURLToPath(new URL("..", import.meta.url)),
            env: process.env,
            encoding: "utf8",
            timeout: TEST_TIMEOUT,
          },
        );
        expect(run.error, String(run.error)).toBeUndefined();
        expect(run.status, run.stderr).toBe(0);
        // Warn-level Nest lines can precede the JSON — take from the
        // first brace.
        const report = JSON.parse(
          run.stdout.slice(run.stdout.indexOf("{")),
        ) as {
          ok: boolean;
          verb: string;
          tenant: { slug: string; status: string };
          artifact: string;
          exportSkipped: boolean;
        };
        expect(report.ok).toBe(true);
        expect(report.verb).toBe("export");
        expect(report.tenant.slug).toBe(cliSlug);
        expect(report.exportSkipped).toBe(false);
        expect(existsSync(report.artifact)).toBe(true);
      } finally {
        rmSync(outDir, { recursive: true, force: true });
        // Retire the seeded tenant even when the run/assertions fail
        // — same path as the rewrap fixture (rows + DEK), swallowing
        // cleanup errors so they don't mask the real failure.
        try {
          const cliTenant = await findTenantForErasure(client, cliSlug);
          if (cliTenant !== undefined) {
            await eraseTenantRows(client, cliTenant);
            await dek.shred(cliTenant.id);
          }
        } catch {
          // cleanup only — never mask the spec's own failure
        }
      }
    },
    TEST_TIMEOUT,
  );
});
