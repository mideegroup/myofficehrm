import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import type {
  AuthPrincipal,
  ScopedGrant,
} from "../../shared/auth/principal.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import type { UserRow } from "../../shared/auth/rows.js";
import { FieldCipherError } from "../../shared/crypto/errors.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { SensitiveRepository } from "../../shared/employee/sensitive.repository.js";
import {
  OrgRepository,
  SEED_SYSADMIN_ROLE_KEY,
} from "../../shared/org/org.repository.js";
import { TenantSeedRepository } from "../../shared/provisioning/tenant-seed.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { specTenantDirectory } from "../../shared/jobs/spec-tenant-directory.js";
import { OrgService } from "../org/org.service.js";
import type { OrgRequestMeta } from "../org/org.service.js";
import { EmployeeService } from "./employee.service.js";
import type { EmployeeRequestMeta } from "./employee.service.js";
import { SENSITIVE_ERROR_CODES } from "./sensitive.errors.js";
import { SensitiveService } from "./sensitive.service.js";
import type { SensitiveRequestMeta } from "./sensitive.service.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";

/**
 * employee-core §2.3's sensitive trio (P2-T10), proven end-to-end —
 * the DEK layer's first real consumers:
 *
 *  • Ciphertext at the ROW level — `bank_accounts.account_number`/
 *    `routing_code` + `tax_identifiers.value` hold `dek1.` envelopes
 *    in the stored row (the repo's raw read shows them); plaintext
 *    lives only in the service. A↛B: tenant A's envelope cannot open
 *    under tenant B's DEK, nor under a different column's AAD.
 *  • §8.3 row-by-row — admin rw (decrypts); manager gets nothing
 *    (empty cell → 403 read / 404 write); self = masked bank
 *    (••••+last4, never a decrypt) + plain comp + plain tax read.
 *  • §2.3 invariants — windows never overlap (succession closes the
 *    open predecessor in-tx; residual overlap 409s), corrections
 *    supersede a live row (dead rows can't be superseded → 422), one
 *    primary bank account (demote-then-promote in one tx), tax
 *    (country,type) unique → 409. Comp is append-only: no update or
 *    delete route exists.
 *  • Audit — writes carry `[REDACTED]` markers for every encrypted
 *    column AND for amountMinor (grouped values redact, §11); a
 *    non-owner read audits `employee.<surface>.read`, the owner's
 *    doesn't. No ciphertext, no plaintext creds in any audit row.
 *  • §3.2 — a promotion carrying `compensation` writes the record in
 *    the SAME tx (immediate + the pending sweep's re-plan, re-using
 *    the pre-minted payload ref); a colliding window fails the whole
 *    event; the payload's comp block is projected out for readers
 *    without `compensation:read`.
 *
 * DB-gated: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL. The crypto
 * half rides the SpecCryptoModule shim (InMemoryTenantKeyStore over
 * the real env KEK — the scope-groups/auth-flows convention) since
 * `hrm/` can't reach catalog's CryptoModule.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();

const directoryModule = specTenantDirectory([
  {
    id: tenantA as TenantId,
    slug: "spec-sensitive-a",
    name: "spec-sensitive-a",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
  {
    id: tenantB as TenantId,
    slug: "spec-sensitive-b",
    name: "spec-sensitive-b",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let sensitive: SensitiveService;
let sensitiveRepo: SensitiveRepository;
let employees: EmployeeService;
let repo: EmployeeRepository;
let org: OrgService;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;
let seeds: TenantSeedRepository;
let dek: TenantDekService;

const seededUserIds: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];

async function bootContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../hrm.module.js"),
  ]);
  // Global like the prod CryptoModule — hrm/ can't reach catalog/'s
  // CryptoModule (the element matrix), so the suite composes the
  // in-memory key store over the real env KEK provider (the
  // scope-groups shim, same shape).
  @Global()
  @Module({
    providers: [
      {
        provide: TenantDekService,
        useFactory: (): TenantDekService =>
          new TenantDekService(
            new InMemoryTenantKeyStore(),
            new EnvKmsProvider(parseKmsMasterKey(process.env.KMS_MASTER_KEY!)),
          ),
      },
    ],
    exports: [TenantDekService],
  })
  class SpecCryptoModule {}
  @Module({
    imports: [SharedModule, HrmModule, SpecCryptoModule, directoryModule],
  })
  class TestModule {}
  const ctx = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run(
    {
      tenantId: tenantId as TenantId,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "job",
    },
    fn,
  );
}

const META: SensitiveRequestMeta & EmployeeRequestMeta & OrgRequestMeta = {
  ip: "203.0.113.19",
  userAgent: "sensitive-spec/1.0",
  requestId: randomUUID(),
};

function grant(
  keys: readonly string[],
  bounds: Partial<ScopedGrant> = {},
): ScopedGrant {
  return {
    roleKey: "spec",
    keys: new Set(keys),
    scopeType:
      bounds.scopeType ??
      (bounds.scopeDepartmentId != null ||
      bounds.scopeLocationId != null ||
      bounds.scopeManagerId != null ||
      bounds.scopeGroupId != null
        ? "scoped"
        : "all"),

    scopeDepartmentId: bounds.scopeDepartmentId ?? null,
    scopeLocationId: bounds.scopeLocationId ?? null,
    scopeManagerId: bounds.scopeManagerId ?? null,
    scopeGroupId: bounds.scopeGroupId ?? null,
  };
}

function actor(
  tenantId: string,
  extra: {
    permissions?: string[];
    roles?: string[];
    userId?: string;
    grants?: ScopedGrant[];
  } = {},
): AuthPrincipal {
  const permissions = new Set(
    extra.permissions ?? [
      "org:read",
      "org:write",
      "employee:read",
      "employee:write",
      "employee:create",
      "compensation:read",
      "compensation:write",
      "financial:read",
      "financial:write",
      "identity:read",
      "identity:write",
    ],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "sensitive-spec@example.invalid",
      displayName: "Sensitive Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(extra.roles ?? []),
    scope: {
      grants: extra.grants ?? [grant([...permissions])],
    },
  };
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) expect(errorCode(err)).toBe(code);
}

const num = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

async function seedOrgRefs(tenantId: string) {
  const a = actor(tenantId);
  const entity = (
    await run(tenantId, () =>
      org.createLegalEntity(
        {
          name: `Spec Entity ${num("E")}`,
          code: num("ENT"),
          country: "LK",
          currencyCode: "LKR",
          timezone: "Asia/Colombo",
        },
        a,
        META,
      ),
    )
  ).item;
  const department = (
    await run(tenantId, () =>
      org.createDepartment(
        {
          name: `Spec Dept ${num("D")}`,
          code: num("DEP"),
          legalEntityId: entity.id,
        },
        a,
        META,
      ),
    )
  ).item;
  const position = (
    await run(tenantId, () =>
      org.createPosition(
        {
          code: num("POS"),
          title: `Spec Position ${num("P")}`,
          departmentId: department.id,
        },
        a,
        META,
      ),
    )
  ).item;
  return { entity, department, position };
}

/** Hire fixture — the service path (all four writes run). */
async function hire(tenantId: string, extra: Record<string, unknown> = {}) {
  const refs = await seedOrgRefs(tenantId);
  const result = await run(tenantId, () =>
    employees.hire(
      {
        firstName: "Spec",
        lastName: `Person-${num("N")}`,
        employeeNumber: num("EMP"),
        legalEntityId: refs.entity.id,
        startDate: "2024-01-15",
        departmentId: refs.department.id,
        positionId: refs.position.id,
        ...extra,
      },
      actor(tenantId),
      META,
    ),
  );
  return { ...result, refs };
}

/** A real user (identity row) — the self fixtures' account half. */
async function seedUser(tenantId: string): Promise<UserRow> {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Sensitive Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  return user;
}

/** Audit actions + payloads for the tenant — the redaction proof. */
async function auditRows(tenantId: string) {
  return run(tenantId, () => orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)));
}
async function auditActions(tenantId: string): Promise<string[]> {
  return (await auditRows(tenantId)).map((r) => r.action);
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootContext();
  context = app.get(TenantContext);
  sensitive = app.get(SensitiveService);
  sensitiveRepo = app.get(SensitiveRepository);
  employees = app.get(EmployeeService);
  repo = app.get(EmployeeRepository);
  org = app.get(OrgService);
  orgRepo = app.get(OrgRepository);
  authRepo = app.get(AuthRepository);
  seeds = app.get(TenantSeedRepository);
  dek = app.get(TenantDekService);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of [tenantA, tenantB]) {
      await run(tenantId, async () => {
        await repo.withTx((tx) => repo.purgeEmployeeData(tx));
        await deleteTenantFixtureRows([tenantId]);
        for (const id of seededRoleIds) await authRepo.deleteRole(id);
        for (const id of seededPermissionIds) {
          await authRepo.deletePermission(id);
        }
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
        await authRepo.deleteAllEvents();
      });
    }
  } finally {
    await app.close();
  }
});

// ── §9 — ciphertext at rest + DEK isolation ────────────────────────

describe("§9 — ciphertext at the row level", () => {
  envIt(
    "bank + tax columns store dek1. envelopes — never plaintext",
    { timeout: TEST_TIMEOUT },
    async () => {
      const seeded = await seeds.seedTenant(tenantA, {
        email: `admin-${randomUUID()}@spec.invalid`,
        normalizedEmail: normalizeEmail(`admin-${randomUUID()}@spec.invalid`),
        displayName: "Spec Admin",
      });
      seededUserIds.push({ tenantId: tenantA, userId: seeded.adminUserId });
      const seededB = await seeds.seedTenant(tenantB, {
        email: `admin-${randomUUID()}@spec.invalid`,
        normalizedEmail: normalizeEmail(`admin-${randomUUID()}@spec.invalid`),
        displayName: "Spec Admin B",
      });
      seededUserIds.push({ tenantId: tenantB, userId: seededB.adminUserId });

      const { item: employee } = await hire(tenantA);
      const admin = actor(tenantA);

      const account = await run(tenantA, () =>
        sensitive.createBankAccount(
          employee.id,
          {
            accountHolder: "Spec Person",
            accountNumber: "0044001122334455",
            routingCode: "ROUT-7788",
            bankName: "Spec Bank",
            isPrimary: true,
          },
          admin,
          META,
        ),
      );
      const identifier = await run(tenantA, () =>
        sensitive.createTaxIdentifier(
          employee.id,
          {
            country: "lk",
            type: "nationalId",
            value: "199012345678",
            expiryDate: null,
          },
          admin,
          META,
        ),
      );

      // The ROW the repo reads is ciphertext — `dek1.` envelopes,
      // never the plaintext.
      const rows = await run(tenantA, () =>
        sensitiveRepo.withTx(async (tx) => ({
          bank: await sensitiveRepo.listBankAccounts(tx, employee.id),
          tax: await sensitiveRepo.listTaxIdentifiers(tx, employee.id),
        })),
      );
      expect(rows.bank).toHaveLength(1);
      expect(rows.bank[0]!.accountNumber.startsWith("dek1.")).toBe(true);
      expect(rows.bank[0]!.accountNumber).not.toContain("0044001122334455");
      expect(rows.bank[0]!.routingCode!.startsWith("dek1.")).toBe(true);
      expect(rows.bank[0]!.routingCode).not.toContain("ROUT-7788");
      expect(rows.bank[0]!.accountNumberLast4).toBe("4455");
      expect(rows.tax[0]!.value.startsWith("dek1.")).toBe(true);
      expect(rows.tax[0]!.value).not.toContain("199012345678");

      // The holder projection decrypts; the stored row never does.
      expect(account.item.accountNumber).toBe("0044001122334455");
      expect(account.item.routingCode).toBe("ROUT-7788");
      expect(account.item.masked).toBe(false);
      expect(identifier.item.value).toBe("199012345678");
      expect(identifier.item.country).toBe("LK"); // uppercased on write

      // A↛B — tenant B's DEK exists but cannot open tenant A's
      // envelope; a different column's AAD can't either.
      await dek.encryptField({
        tenantId: tenantB,
        field: "bank_accounts.account_number",
        plaintext: "warm B's dek",
      });
      await expect(
        dek.decryptField({
          tenantId: tenantB,
          field: "bank_accounts.account_number",
          ciphertext: rows.bank[0]!.accountNumber,
        }),
      ).rejects.toBeInstanceOf(FieldCipherError);
      await expect(
        dek.decryptField({
          tenantId: tenantA,
          field: "tax_identifiers.value",
          ciphertext: rows.bank[0]!.accountNumber,
        }),
      ).rejects.toBeInstanceOf(FieldCipherError);
    },
  );
});

// ── §8.3 — the matrix row-by-row ───────────────────────────────────

describe("§8.3 — matrix honored row-by-row", () => {
  envIt(
    "admin rw: full decrypt both ways; manager gets nothing; self masked bank / plain comp / plain tax",
    { timeout: TEST_TIMEOUT },
    async () => {
      const selfUser = await seedUser(tenantA);
      const { item: me } = await hire(tenantA, { userId: selfUser.id });
      const { item: report } = await hire(tenantA, { managerId: me.id });
      const admin = actor(tenantA);

      // Seed one of each surface on the report's row.
      await run(tenantA, () =>
        sensitive.createBankAccount(
          report.id,
          {
            accountHolder: "Report Person",
            accountNumber: "9988776655",
            routingCode: "R-998",
            bankName: "Spec Bank",
            isPrimary: true,
          },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        sensitive.createCompensation(
          report.id,
          {
            effectiveFrom: "2024-01-15",
            effectiveTo: null,
            amountMinor: "12500000",
            currencyCode: "LKR",
            payFrequency: "monthly",
            reason: "hire",
          },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        sensitive.createTaxIdentifier(
          report.id,
          { country: "LK", type: "taxId", value: "TIN-9988", expiryDate: null },
          admin,
          META,
        ),
      );

      // Admin (holder) — decrypts plaintext on read, writes all three.
      const adminBank = await run(tenantA, () =>
        sensitive.listBankAccounts(report.id, admin, META),
      );
      expect(adminBank.items[0]!.accountNumber).toBe("9988776655");
      expect(adminBank.items[0]!.masked).toBe(false);

      // Manager — `team:read` covers the row; the matrix's manager
      // cells for compensation/financial/identity are EMPTY → reads
      // deny 403 (group miss on a readable row), writes deny at the
      // employee:write parent gate (404 posture).
      const manager = actor(tenantA, {
        userId: selfUser.id,
        permissions: ["team:read"],
        grants: [grant(["team:read"])],
      });
      await expectHttpError(
        run(tenantA, () =>
          sensitive.listBankAccounts(report.id, manager, META),
        ),
        403,
        "PERMISSION_DENIED",
      );
      await expectHttpError(
        run(tenantA, () =>
          sensitive.listCompensation(report.id, manager, META),
        ),
        403,
        "PERMISSION_DENIED",
      );
      await expectHttpError(
        run(tenantA, () =>
          sensitive.listTaxIdentifiers(report.id, manager, META),
        ),
        403,
        "PERMISSION_DENIED",
      );
      await expectHttpError(
        run(tenantA, () =>
          sensitive.createBankAccount(
            report.id,
            {
              accountHolder: "Nope",
              accountNumber: "11112222",
              isPrimary: false,
            },
            manager,
            META,
          ),
        ),
        404,
      );

      // Self — bank masked (••••+last4, `masked: true`); comp plain;
      // tax plain (identity's self cell is `read`).
      const self = actor(tenantA, {
        userId: selfUser.id,
        permissions: [],
        grants: [],
      });
      await run(tenantA, () =>
        sensitive.createBankAccount(
          me.id,
          {
            accountHolder: "Self Person",
            accountNumber: "777788889999",
            routingCode: "R-SELF",
            isPrimary: true,
          },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        sensitive.createCompensation(
          me.id,
          {
            effectiveFrom: "2024-01-15",
            effectiveTo: null,
            amountMinor: "9000000",
            currencyCode: "LKR",
            payFrequency: "monthly",
            reason: "hire",
          },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        sensitive.createTaxIdentifier(
          me.id,
          {
            country: "LK",
            type: "passport",
            value: "N998877",
            expiryDate: null,
          },
          admin,
          META,
        ),
      );

      const selfBank = await run(tenantA, () =>
        sensitive.listBankAccounts(me.id, self, META),
      );
      expect(selfBank.items).toHaveLength(1);
      expect(selfBank.items[0]!.accountNumber).toBe("••••9999");
      expect(selfBank.items[0]!.routingCode).toBe("••••");
      expect(selfBank.items[0]!.masked).toBe(true);
      const selfComp = await run(tenantA, () =>
        sensitive.listCompensation(me.id, self, META),
      );
      expect(selfComp.items[0]!.amountMinor).toBe("9000000");
      const selfTax = await run(tenantA, () =>
        sensitive.listTaxIdentifiers(me.id, self, META),
      );
      expect(selfTax.items[0]!.value).toBe("N998877");
    },
  );

  envIt(
    "scoped `financial:read` bound to the row decrypts; an out-of-scope bound 404s",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee, refs } = await hire(tenantA);
      const admin = actor(tenantA);
      await run(tenantA, () =>
        sensitive.createBankAccount(
          employee.id,
          {
            accountHolder: "Scoped",
            accountNumber: "1122334455",
            isPrimary: false,
          },
          admin,
          META,
        ),
      );
      // A bounded grant covering the employee's department reads.
      const bound = actor(tenantA, {
        permissions: ["employee:read", "financial:read"],
        grants: [
          grant(["employee:read", "financial:read"], {
            scopeDepartmentId: refs.department.id,
          }),
        ],
      });
      const read = await run(tenantA, () =>
        sensitive.listBankAccounts(employee.id, bound, META),
      );
      expect(read.items[0]!.accountNumber).toBe("1122334455");
      // A different department's bound doesn't cover this row.
      const otherDept = (
        await run(tenantA, () =>
          org.createDepartment(
            {
              name: `Spec Other ${num("O")}`,
              code: num("DEP"),
              legalEntityId: refs.entity.id,
            },
            admin,
            META,
          ),
        )
      ).item;
      const misBound = actor(tenantA, {
        permissions: ["employee:read", "financial:read"],
        grants: [
          grant(["employee:read", "financial:read"], {
            scopeDepartmentId: otherDept.id,
          }),
        ],
      });
      await expectHttpError(
        run(tenantA, () =>
          sensitive.listBankAccounts(employee.id, misBound, META),
        ),
        404,
      );
    },
  );
});

// ── §2.3 — invariants ──────────────────────────────────────────────

describe("§2.3 — invariants", () => {
  envIt(
    "succession closes the open window in-tx; overlaps 409; corrections supersede live rows only",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const admin = actor(tenantA);

      const r1 = (
        await run(tenantA, () =>
          sensitive.createCompensation(
            employee.id,
            {
              effectiveFrom: "2024-01-15",
              effectiveTo: null,
              amountMinor: "8000000",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "hire",
            },
            admin,
            META,
          ),
        )
      ).item;

      // A review raise: the open predecessor closes at the successor's
      // effectiveFrom — the same tx.
      const r2 = (
        await run(tenantA, () =>
          sensitive.createCompensation(
            employee.id,
            {
              effectiveFrom: "2025-01-01",
              effectiveTo: null,
              amountMinor: "9500000",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "review",
            },
            admin,
            META,
          ),
        )
      ).item;
      let rows = (
        await run(tenantA, () =>
          sensitive.listCompensation(employee.id, admin, META),
        )
      ).items;
      const closed = rows.find((r) => r.id === r1.id)!;
      expect(closed.effectiveTo).toBe("2025-01-01");
      expect(rows.filter((r) => r.effectiveTo === null)).toHaveLength(1);

      // An overlapping closed-window insert — 409, never a raw error.
      await expectHttpError(
        run(tenantA, () =>
          sensitive.createCompensation(
            employee.id,
            {
              effectiveFrom: "2024-06-01",
              effectiveTo: "2026-06-01",
              amountMinor: "1",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "review",
            },
            admin,
            META,
          ),
        ),
        409,
        SENSITIVE_ERROR_CODES.COMPENSATION_OVERLAP,
      );

      // A backwards overlap the close can't resolve (open row starts
      // AFTER the new window) — 409.
      await expectHttpError(
        run(tenantA, () =>
          sensitive.createCompensation(
            employee.id,
            {
              effectiveFrom: "2023-01-01",
              effectiveTo: null,
              amountMinor: "1",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "review",
            },
            admin,
            META,
          ),
        ),
        409,
        SENSITIVE_ERROR_CODES.COMPENSATION_OVERLAP,
      );

      // Correction — supersedes the live row, voids it entirely.
      const correction = (
        await run(tenantA, () =>
          sensitive.createCompensation(
            employee.id,
            {
              effectiveFrom: "2025-01-01",
              effectiveTo: null,
              amountMinor: "9600000",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "correction",
              supersedesId: r2.id,
            },
            admin,
            META,
          ),
        )
      ).item;
      rows = (
        await run(tenantA, () =>
          sensitive.listCompensation(employee.id, admin, META),
        )
      ).items;
      const voided = rows.find((r) => r.id === r2.id)!;
      expect(voided.supersededBy).toBe(correction.id);
      expect(correction.supersedesId).toBe(r2.id);

      // A correction naming a DEAD row → 422 (not live).
      await expectHttpError(
        run(tenantA, () =>
          sensitive.createCompensation(
            employee.id,
            {
              effectiveFrom: "2025-01-01",
              effectiveTo: null,
              amountMinor: "9700000",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "correction",
              supersedesId: r2.id,
            },
            admin,
            META,
          ),
        ),
        422,
      );

      // A correction naming another employee's row → 422.
      const { item: other } = await hire(tenantA);
      const foreign = (
        await run(tenantA, () =>
          sensitive.createCompensation(
            other.id,
            {
              effectiveFrom: "2024-01-15",
              effectiveTo: null,
              amountMinor: "5000000",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "hire",
            },
            admin,
            META,
          ),
        )
      ).item;
      await expectHttpError(
        run(tenantA, () =>
          sensitive.createCompensation(
            employee.id,
            {
              effectiveFrom: "2025-01-01",
              effectiveTo: null,
              amountMinor: "1",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "correction",
              supersedesId: foreign.id,
            },
            admin,
            META,
          ),
        ),
        422,
      );

      // Inverted window — 422 (the refine guard).
      await expectHttpError(
        run(tenantA, () =>
          sensitive.createCompensation(
            employee.id,
            {
              effectiveFrom: "2025-01-01",
              effectiveTo: "2024-01-01",
              amountMinor: "1",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "review",
            },
            admin,
            META,
          ),
        ),
        422,
      );
    },
  );

  envIt(
    "bank primary — promote/demote in one tx, never two primaries",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const admin = actor(tenantA);
      const a = (
        await run(tenantA, () =>
          sensitive.createBankAccount(
            employee.id,
            {
              accountHolder: "A",
              accountNumber: "100000001",
              isPrimary: true,
            },
            admin,
            META,
          ),
        )
      ).item;
      const b = (
        await run(tenantA, () =>
          sensitive.createBankAccount(
            employee.id,
            {
              accountHolder: "B",
              accountNumber: "200000002",
              isPrimary: true,
            },
            admin,
            META,
          ),
        )
      ).item;
      let rows = (
        await run(tenantA, () =>
          sensitive.listBankAccounts(employee.id, admin, META),
        )
      ).items;
      expect(rows.filter((r) => r.isPrimary)).toHaveLength(1);
      expect(rows.find((r) => r.isPrimary)!.id).toBe(b.id);
      expect(rows.find((r) => r.id === a.id)!.isPrimary).toBe(false);

      // PATCH promote — the same demote-then-write inside one tx.
      await run(tenantA, () =>
        sensitive.updateBankAccount(
          employee.id,
          a.id,
          { isPrimary: true },
          admin,
          META,
        ),
      );
      rows = (
        await run(tenantA, () =>
          sensitive.listBankAccounts(employee.id, admin, META),
        )
      ).items;
      expect(rows.filter((r) => r.isPrimary)).toHaveLength(1);
      expect(rows.find((r) => r.isPrimary)!.id).toBe(a.id);
    },
  );

  envIt(
    "tax (country,type) unique — a second identifier of the same kind 409s; creds rotate via PATCH",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const admin = actor(tenantA);
      const first = (
        await run(tenantA, () =>
          sensitive.createTaxIdentifier(
            employee.id,
            {
              country: "LK",
              type: "nationalId",
              value: "NID-1",
              expiryDate: null,
            },
            admin,
            META,
          ),
        )
      ).item;
      await expectHttpError(
        run(tenantA, () =>
          sensitive.createTaxIdentifier(
            employee.id,
            {
              country: "LK",
              type: "nationalId",
              value: "NID-2",
              expiryDate: null,
            },
            admin,
            META,
          ),
        ),
        409,
        SENSITIVE_ERROR_CODES.TAX_IDENTIFIER_EXISTS,
      );
      // A different type under the same country is fine.
      await run(tenantA, () =>
        sensitive.createTaxIdentifier(
          employee.id,
          { country: "LK", type: "taxId", value: "TIN-1", expiryDate: null },
          admin,
          META,
        ),
      );
      // PATCH rotates the value — the stored row re-seals, never plaintext.
      const updated = await run(tenantA, () =>
        sensitive.updateTaxIdentifier(
          employee.id,
          first.id,
          { value: "NID-1-RENEWED", expiryDate: "2030-01-01" },
          admin,
          META,
        ),
      );
      if (!("value" in updated.item)) throw new Error("expected full DTO");
      expect(updated.item.value).toBe("NID-1-RENEWED");
      const raw = await run(tenantA, () =>
        sensitiveRepo.withTx(async (tx) =>
          sensitiveRepo.findTaxIdentifierById(tx, first.id),
        ),
      );
      expect(raw!.value.startsWith("dek1.")).toBe(true);
      expect(raw!.value).not.toContain("NID-1-RENEWED");
    },
  );
});

// ── Audit — redaction markers + non-owner read rows ────────────────

describe("§4/§7 — audit redaction + read rows", () => {
  envIt(
    "write audits carry [REDACTED] markers; no creds/plaintext/ciphertext in any audit row; non-owner reads audit",
    { timeout: TEST_TIMEOUT },
    async () => {
      const selfUser = await seedUser(tenantA);
      const { item: employee } = await hire(tenantA, { userId: selfUser.id });
      const admin = actor(tenantA);
      const before = (await auditActions(tenantA)).length;

      await run(tenantA, () =>
        sensitive.createBankAccount(
          employee.id,
          {
            accountHolder: "Audited",
            accountNumber: "555566667777",
            routingCode: "R-AUDIT",
            isPrimary: true,
          },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        sensitive.createTaxIdentifier(
          employee.id,
          {
            country: "LK",
            type: "taxId",
            value: "TIN-SECRET",
            expiryDate: null,
          },
          admin,
          META,
        ),
      );
      await run(tenantA, () =>
        sensitive.createCompensation(
          employee.id,
          {
            effectiveFrom: "2024-01-15",
            effectiveTo: null,
            amountMinor: "42424200",
            currencyCode: "LKR",
            payFrequency: "monthly",
            reason: "hire",
          },
          admin,
          META,
        ),
      );
      // A non-owner read of each surface audits.
      await run(tenantA, () =>
        sensitive.listBankAccounts(employee.id, admin, META),
      );
      await run(tenantA, () =>
        sensitive.listCompensation(employee.id, admin, META),
      );
      await run(tenantA, () =>
        sensitive.listTaxIdentifiers(employee.id, admin, META),
      );

      const rows = await auditRows(tenantA);
      const fresh = rows.slice(before);
      const actions = fresh.map((r) => r.action);
      expect(actions).toContain("employee.bankAccount.created");
      expect(actions).toContain("employee.taxIdentifier.created");
      expect(actions).toContain("employee.compensation.created");
      expect(actions).toContain("employee.bankAccount.read");
      expect(actions).toContain("employee.compensation.read");
      expect(actions).toContain("employee.taxIdentifier.read");

      // Every fresh audit row's serialized payload is scanned — no
      // plaintext cred, no ciphertext, no amount value survives; the
      // markers are present.
      for (const r of fresh) {
        const blob = JSON.stringify({
          newValues: r.newValues,
          previousValues: r.previousValues,
        });
        expect(blob).not.toContain("555566667777");
        expect(blob).not.toContain("R-AUDIT");
        expect(blob).not.toContain("TIN-SECRET");
        expect(blob).not.toContain("42424200");
        expect(blob).not.toContain("dek1.");
      }
      const bankCreated = fresh.find(
        (r) => r.action === "employee.bankAccount.created",
      )!;
      const nv = bankCreated.newValues as Record<string, unknown>;
      expect(nv["accountNumber"]).toBe("[REDACTED]");
      expect(nv["routingCode"]).toBe("[REDACTED]");
      expect(nv["accountNumberLast4"]).toBe("7777");
      const compCreated = fresh.find(
        (r) => r.action === "employee.compensation.created",
      )!;
      expect(
        (compCreated.newValues as Record<string, unknown>)["amountMinor"],
      ).toBe("[REDACTED]");

      // The OWNER's own reads never audit.
      const self = actor(tenantA, {
        userId: selfUser.id,
        permissions: [],
        grants: [],
      });
      const ownBefore = (await auditActions(tenantA)).length;
      await run(tenantA, () =>
        sensitive.listBankAccounts(employee.id, self, META),
      );
      await run(tenantA, () =>
        sensitive.listCompensation(employee.id, self, META),
      );
      const ownAfter = await auditActions(tenantA);
      expect(ownAfter.slice(ownBefore)).not.toContain(
        "employee.bankAccount.read",
      );
      expect(ownAfter.slice(ownBefore)).not.toContain(
        "employee.compensation.read",
      );
    },
  );
});

// ── §3.2 — the promotion seam ──────────────────────────────────────

describe("§3.2 — promotion writes comp in the same tx", () => {
  envIt(
    "immediate: comp record lands with reason=promotion, payload carries the pre-minted ref; a colliding window fails the whole event",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee } = await hire(tenantA);
      const admin = actor(tenantA);

      // Existing open window — the promotion closes it in-tx.
      const existing = (
        await run(tenantA, () =>
          sensitive.createCompensation(
            employee.id,
            {
              effectiveFrom: "2024-01-15",
              effectiveTo: null,
              amountMinor: "8000000",
              currencyCode: "LKR",
              payFrequency: "monthly",
              reason: "hire",
            },
            admin,
            META,
          ),
        )
      ).item;

      const event = await run(tenantA, () =>
        employees.recordEvent(
          employee.id,
          {
            type: "promotion",
            effectiveDate: "2025-03-01",
            jobTitle: "Senior Engineer",
            compensation: {
              amountMinor: "11000000",
              currencyCode: "LKR",
              payFrequency: "monthly",
            },
          },
          admin,
          META,
        ),
      );
      const payload = event.item.payload as Record<string, unknown>;
      const compId = payload["compensationRecordId"] as string;
      expect(compId).toBeDefined();
      const changes = payload["changes"] as Record<string, unknown>;
      expect(changes["compensation"]).toBeDefined();

      const comp = (
        await run(tenantA, () =>
          sensitive.getCompensation(employee.id, compId, admin, META),
        )
      ).item;
      expect(comp.reason).toBe("promotion");
      expect(comp.effectiveFrom).toBe("2025-03-01");
      expect(comp.effectiveTo).toBeNull();
      expect(comp.amountMinor).toBe("11000000");
      // The predecessor's window closed at the promotion date.
      const history = (
        await run(tenantA, () =>
          sensitive.listCompensation(employee.id, admin, META),
        )
      ).items;
      expect(history.find((r) => r.id === existing.id)!.effectiveTo).toBe(
        "2025-03-01",
      );

      // A promotion whose comp collides with a CLOSED window fails
      // the whole event in-tx — no comp row, no event row. The window
      // sits INSIDE the employment period (start 2024-01-15) so the
      // 409 — not the 422 employment-range check — is what fires.
      const { item: collider } = await hire(tenantA);
      await run(tenantA, () =>
        sensitive.createCompensation(
          collider.id,
          {
            effectiveFrom: "2024-02-01",
            effectiveTo: "2024-06-30",
            amountMinor: "7000000",
            currencyCode: "LKR",
            payFrequency: "monthly",
            reason: "hire",
          },
          admin,
          META,
        ),
      );
      const eventsBefore = (
        await run(tenantA, () =>
          employees.listLifecycleEvents(collider.id, admin, META),
        )
      ).items.length;
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            collider.id,
            {
              type: "promotion",
              effectiveDate: "2024-03-01",
              jobTitle: "Retro Title",
              compensation: {
                amountMinor: "1",
                currencyCode: "LKR",
                payFrequency: "monthly",
                effectiveTo: "2024-03-15",
              },
            },
            admin,
            META,
          ),
        ),
        409,
        SENSITIVE_ERROR_CODES.COMPENSATION_OVERLAP,
      );
      const eventsAfter = (
        await run(tenantA, () =>
          employees.listLifecycleEvents(collider.id, admin, META),
        )
      ).items;
      expect(eventsAfter).toHaveLength(eventsBefore);

      // employee:write alone can't carry comp — the group write gate.
      const writer = actor(tenantA, {
        permissions: ["employee:read", "employee:write"],
        grants: [grant(["employee:read", "employee:write"])],
      });
      await expectHttpError(
        run(tenantA, () =>
          employees.recordEvent(
            employee.id,
            {
              type: "promotion",
              effectiveDate: "2025-04-01",
              jobTitle: "Blocked",
              compensation: {
                amountMinor: "1",
                currencyCode: "LKR",
                payFrequency: "monthly",
              },
            },
            writer,
            META,
          ),
        ),
        403,
        "PERMISSION_DENIED",
      );
    },
  );

  envIt(
    "pending: the sweep's re-plan writes comp with the payload's pre-minted id; non-comp readers see the event without the comp block",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee, employment } = await hire(tenantA);
      const admin = actor(tenantA);
      const compId = randomUUID();
      // A pending promotion row — the durable-input payload the
      // record path mints (verified by the immediate-apply spec).
      await run(tenantA, () =>
        repo.withTx(async (tx) =>
          repo.insertLifecycleEvent(tx, {
            employeeId: employee.id,
            type: "promotion",
            effectiveDate: "2024-06-01",
            payload: {
              employmentId: employment.id,
              changes: {
                jobTitle: { from: null, to: "Pending Lead" },
                compensation: {
                  to: {
                    id: compId,
                    amountMinor: "13000000",
                    currencyCode: "LKR",
                    payFrequency: "monthly",
                    effectiveFrom: "2024-06-01",
                    effectiveTo: null,
                  },
                },
              },
              compensationRecordId: compId,
            },
            reason: null,
            actorId: admin.userId,
            appliedAt: null,
          }),
        ),
      );
      const applied = await run(tenantA, () =>
        employees.applyPendingLifecycleEvents(META),
      );
      expect(applied.failed).toBe(0);
      const comp = (
        await run(tenantA, () =>
          sensitive.getCompensation(employee.id, compId, admin, META),
        )
      ).item;
      expect(comp.reason).toBe("promotion");
      expect(comp.effectiveFrom).toBe("2024-06-01");
      expect(comp.amountMinor).toBe("13000000");

      // The stored payload still carries the comp block for comp
      // readers; readers without `compensation:read` get it stripped.
      const listed = await run(tenantA, () =>
        employees.listLifecycleEvents(employee.id, admin, META),
      );
      const stored = listed.items.find(
        (e) =>
          (e.payload as Record<string, unknown>)["compensationRecordId"] ===
          compId,
      );
      expect(stored).toBeDefined();
      const noComp = actor(tenantA, {
        permissions: ["employee:read"],
        grants: [grant(["employee:read"])],
      });
      const listedManager = await run(tenantA, () =>
        employees.listLifecycleEvents(employee.id, noComp, META),
      );
      const stripped = listedManager.items.find((e) => e.id === stored!.id)!;
      const strippedPayload = stripped.payload as Record<string, unknown>;
      expect(strippedPayload["compensationRecordId"]).toBeUndefined();
      expect(
        (strippedPayload["changes"] as Record<string, unknown>)["compensation"],
      ).toBeUndefined();
      // The employment fields still show — only the comp block is gone.
      expect(
        (strippedPayload["changes"] as Record<string, unknown>)["jobTitle"],
      ).toBeDefined();
    },
  );

  envIt(
    "purged employee: a pending comp promotion can't apply — the sweep fails closed, the event stays pending, no comp row mints",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: employee, employment } = await hire(tenantA);
      const admin = actor(tenantA);
      const compId = randomUUID();
      await run(tenantA, () =>
        repo.withTx(async (tx) =>
          repo.insertLifecycleEvent(tx, {
            employeeId: employee.id,
            type: "promotion",
            effectiveDate: "2024-06-01",
            payload: {
              employmentId: employment.id,
              changes: {
                jobTitle: { from: null, to: "Ghost Lead" },
                compensation: {
                  to: {
                    id: compId,
                    amountMinor: "1",
                    currencyCode: "LKR",
                    payFrequency: "monthly",
                    effectiveFrom: "2024-06-01",
                    effectiveTo: null,
                  },
                },
              },
              compensationRecordId: compId,
            },
            reason: null,
            actorId: admin.userId,
            appliedAt: null,
          }),
        ),
      );

      // The purge freezes the row — the pending event survives (purge
      // never deletes lifecycle_events / compensation_records) but the
      // sweep's purgedAt guard must refuse to apply it. Purge needs
      // employee:archive + employee:purge on an ARCHIVED row.
      const purger = actor(tenantA, {
        permissions: ["employee:read", "employee:archive", "employee:purge"],
      });
      await run(tenantA, () => employees.archive(employee.id, purger, META));
      await run(tenantA, () =>
        employees.purge(employee.id, "spec purge", purger, META),
      );
      const applied = await run(tenantA, () =>
        employees.applyPendingLifecycleEvents(META),
      );
      // Frozen, not failed — a purged row's due event is SKIPPED (the
      // consumer's `failed > 0` retry gate must not trip on it).
      expect(applied.applied).toBe(0);
      expect(applied.failed).toBe(0);

      // No comp row — proven at the row level (the service's row
      // gates 404 a purged employee outright, so the absence proof
      // belongs here).
      const row = await run(tenantA, () =>
        sensitiveRepo.withTx((tx) =>
          sensitiveRepo.findCompensationById(tx, compId),
        ),
      );
      expect(row).toBeUndefined();

      // The event stays pending — the sysadmin unpurge path lets it
      // land (recorded sweep semantics); row-level read again because
      // the service view gates purged rows out.
      const rows = await run(tenantA, () =>
        repo.withTx((tx) =>
          repo.listLifecycleEventsByEmployee(tx, employee.id),
        ),
      );
      const ev = rows.find(
        (e) =>
          ((e.payload ?? {}) as Record<string, unknown>)[
            "compensationRecordId"
          ] === compId,
      )!;
      expect(ev.appliedAt).toBeNull();

      // The recovery half: a sysadmin unpurges the row, and the NEXT
      // sweep lands the deferred event — the promotion applies with
      // the payload's pre-minted comp id.
      const sa = actor(tenantA, { roles: [SEED_SYSADMIN_ROLE_KEY] });
      await run(tenantA, () => employees.unpurge(employee.id, sa, META));
      const second = await run(tenantA, () =>
        employees.applyPendingLifecycleEvents(META),
      );
      expect(second.applied).toBe(1);
      expect(second.failed).toBe(0);
      const minted = await run(tenantA, () =>
        sensitiveRepo.withTx((tx) =>
          sensitiveRepo.findCompensationById(tx, compId),
        ),
      );
      expect(minted).toBeDefined();
      expect(minted!.reason).toBe("promotion");
      expect(minted!.effectiveFrom).toBe("2024-06-01");
      const reapplied = await run(tenantA, () =>
        repo.withTx((tx) =>
          repo.listLifecycleEventsByEmployee(tx, employee.id),
        ),
      );
      expect(reapplied.find((e) => e.id === ev.id)!.appliedAt).not.toBeNull();
    },
  );
});
