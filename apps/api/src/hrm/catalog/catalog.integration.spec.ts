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
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "../../shared/crypto/env-kms.provider.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "../../shared/crypto/tenant-key-store.js";
import { CatalogRepository } from "../../shared/catalog/catalog.repository.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { normalizeCatalogName } from "../../shared/catalog/catalog-match.js";
import { OrgRepository } from "../../shared/org/org.repository.js";
import { TenantSeedRepository } from "../../shared/provisioning/tenant-seed.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import { specTenantDirectory } from "../../shared/jobs/spec-tenant-directory.js";
import { RowsetService } from "../employee/rowset.service.js";
import type { RowsetRequestMeta } from "../employee/rowset.service.js";
import { EmployeeService } from "../employee/employee.service.js";
import type { EmployeeRequestMeta } from "../employee/employee.service.js";
import { OrgService } from "../org/org.service.js";
import type { OrgRequestMeta } from "../org/org.service.js";
import { CATALOG_ERROR_CODES } from "./catalog.errors.js";
import { CatalogService } from "./catalog.service.js";
import type { CatalogRequestMeta, SkillDto } from "./catalog.service.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  SYSTEM_PRINCIPAL_ID,
  TEST_ACTOR_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";

/**
 * The §6 tenant-catalog pattern (P2-T8 retrofit), proven end-to-end on
 * a real seeded tenant (employee-core §6 + `03` §6/§10):
 *
 *  • `skills` starts EMPTY; `qualification_types` is provisioned with
 *    the canon starter vocabulary (8 rows, is_default, created_by=SYSTEM_PRINCIPAL_ID
 *    — the adr/0009 system convention).
 *  • Reuse-on-write — a typed name normalizes to the SAME catalog row
 *    across employees (one row serves N); an archived-merged name
 *    re-typed redirects one hop to its merge target, zero new rows;
 *    `UNIQUE (employee, skill)` turns a repeat attach into a 409.
 *  • Merge — repoints refs + dedupes collisions (max(level, years),
 *    target row wins) + tombstones + archives the source, ONE tx;
 *    merge-into-archived is FORBIDDEN (one-hop pointer rule).
 *  • `is_default` is suggestion visibility ONLY — promote/demote flip
 *    it; nothing else changes.
 *  • Suggestion ordering — exact > is_default > fuzzy > archived-merged
 *    redirects; `canCreateNew` is honest.
 *  • §10 lifecycle — archive is reference-gated (merge-first 409;
 *    RESTRICT backstops), purge needs a reason, restore/unpurge/
 *    hard-delete follow the shared profile; the OR-read gate lets an
 *    `employee:write` holder pick without catalog keys.
 *
 * DB-gated like the rowset spec: BUSINESS_DATABASE_URL +
 * CATALOG_DATABASE_URL; the real Nest DI tree under `TenantContext.run`.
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
    slug: "spec-catalog-a",
    name: "spec-catalog-a",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
  {
    id: tenantB as TenantId,
    slug: "spec-catalog-b",
    name: "spec-catalog-b",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let catalog: CatalogService;
let catalogRepo: CatalogRepository;
let rowset: RowsetService;
let employees: EmployeeService;
let repo: EmployeeRepository;
let org: OrgService;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;
let seeds: TenantSeedRepository;

const seededUserIds: { tenantId: string; userId: string }[] = [];

async function bootContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../hrm.module.js"),
  ]);
  // Global like the prod CryptoModule — the suite can't reach
  // catalog/'s CryptoModule (the element matrix); the in-memory key
  // store over the real env KEK satisfies SharedModule's DEK
  // consumers (the scope-groups shim, same shape).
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

const META: CatalogRequestMeta &
  RowsetRequestMeta &
  EmployeeRequestMeta &
  OrgRequestMeta = {
  ip: "203.0.113.12",
  userAgent: "catalog-spec/1.0",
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
      "employee:archive",
      "employee:restore",
      "employee:purge",
      "employee:hard-delete",
      "identity:read",
      "identity:write",
      "skills:read",
      "skills:write",
      "skills:archive",
      "skills:restore",
      "skills:purge",
      "skills:hard-delete",
      "qualification-types:read",
      "qualification-types:write",
      "qualification-types:archive",
      "qualification-types:restore",
      "qualification-types:purge",
      "qualification-types:hard-delete",
    ],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "catalog-spec@example.invalid",
      displayName: "Catalog Spec",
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

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  code?: string,
): Promise<void> {
  const err = await promise.catch((e: unknown) => e);
  expect(err).toBeInstanceOf(HttpException);
  expect((err as HttpException).getStatus()).toBe(status);
  if (code !== undefined) {
    const body = (err as HttpException).getResponse();
    expect(
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)["code"]
        : undefined,
    ).toBe(code);
  }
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

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootContext();
  context = app.get(TenantContext);
  catalog = app.get(CatalogService);
  catalogRepo = app.get(CatalogRepository);
  rowset = app.get(RowsetService);
  employees = app.get(EmployeeService);
  repo = app.get(EmployeeRepository);
  org = app.get(OrgService);
  orgRepo = app.get(OrgRepository);
  authRepo = app.get(AuthRepository);
  seeds = app.get(TenantSeedRepository);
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
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
        await authRepo.deleteAllEvents();
      });
    }
  } finally {
    await app.close();
  }
});

// ── Provisioning vocab ──────────────────────────────────────────────

describe("§6 catalogs — provisioning state", () => {
  envIt(
    "seedTenant writes the 8 default qualification types stamped by the system principal; skills stays empty",
    { timeout: TEST_TIMEOUT },
    async () => {
      const seeded = await seeds.seedTenant(tenantB, {
        email: `admin-${randomUUID()}@spec.invalid`,
        normalizedEmail: normalizeEmail(`admin-${randomUUID()}@spec.invalid`),
        displayName: "Spec Admin",
      });
      seededUserIds.push({ tenantId: tenantB, userId: seeded.adminUserId });

      const types = await run(tenantB, () =>
        catalogRepo.withTx((tx) => catalogRepo.listQualificationTypes(tx)),
      );
      expect(types).toHaveLength(8);
      for (const t of types) {
        expect(t.isDefault).toBe(true);
        expect(t.createdBy).toBe(SYSTEM_PRINCIPAL_ID);
        expect(t.deletedAt).toBeNull();
      }
      expect(types.map((t) => t.name).sort()).toEqual([
        "BSc",
        "Certificate",
        "Diploma",
        "Higher Diploma",
        "MBA",
        "MSc",
        "PhD",
        "Professional Qualification",
      ]);
      const skillRows = await run(tenantB, () =>
        catalogRepo.withTx((tx) => catalogRepo.listSkills(tx)),
      );
      expect(skillRows).toHaveLength(0);

      // The catalog keys are seeded permissions; the seeded admin holds them.
      for (const key of ["skills:read", "qualification-types:write"]) {
        const perm = await run(tenantB, () =>
          authRepo.findPermissionByKey(key),
        );
        expect(perm, `seeded permission ${key}`).toBeDefined();
      }
      const keys = await run(tenantB, () =>
        authRepo.permissionKeysForUser(seeded.adminUserId),
      );
      expect(keys.includes("skills:write")).toBe(true);
      expect(keys.includes("qualification-types:hard-delete")).toBe(true);
    },
  );
});

// ── Reuse-on-write ──────────────────────────────────────────────────

describe("§6 catalog — reuse-on-write + suggestion endpoint", () => {
  envIt(
    "typed names normalize to ONE catalog row across employees; non-default first-entry; repeat attach 409s",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: e1 } = await hire(tenantA);
      const { item: e2 } = await hire(tenantA);
      const a = actor(tenantA);

      const s1 = await run(tenantA, () =>
        rowset.createSkill(
          e1.id,
          { name: "Payroll  &  Tax!!", level: "advanced" },
          a,
          META,
        ),
      );
      const s2 = await run(tenantA, () =>
        rowset.createSkill(
          e2.id,
          { name: " payroll TAX ", level: "beginner" },
          a,
          META,
        ),
      );
      // Normalized collision → the SAME catalog row serves both.
      expect(s1.item.skillId).toBe(s2.item.skillId);
      expect(s1.item.name).toBe("Payroll  &  Tax!!"); // display kept
      const catalogRows = await run(tenantA, () =>
        catalogRepo.withTx((tx) => catalogRepo.listSkills(tx)),
      );
      const match = catalogRows.filter((r) => r.id === s1.item.skillId);
      expect(match).toHaveLength(1);
      expect(match[0]!.nameNormalized).toBe(
        normalizeCatalogName("Payroll  &  Tax!!"),
      );
      expect(match[0]!.isDefault).toBe(false); // first-entered = non-default
      expect(match[0]!.createdBy).toBe(a.userId); // created_by = caller

      // A repeat attach on the SAME employee 409s (UNIQUE employee+skill).
      await expectHttpError(
        run(tenantA, () =>
          rowset.createSkill(
            e1.id,
            { name: "payroll tax", level: "expert" },
            a,
            META,
          ),
        ),
        409,
        "SKILL_ALREADY_HELD",
      );
    },
  );

  envIt(
    "suggestion ordering — exact > is_default > fuzzy > archived-merged redirect; non-matching buckets score-filter; canCreateNew honest",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: emp } = await hire(tenantA);
      const a = actor(tenantA);
      // Materialize catalog rows via the employee write path.
      const kubernetes = await run(tenantA, () =>
        rowset.createSkill(
          emp.id,
          { name: "Kubernetes", level: "intermediate" },
          a,
          META,
        ),
      );
      const kubeflow = await run(tenantA, () =>
        rowset.createSkill(
          emp.id,
          { name: "Kubeflow", level: "beginner" },
          a,
          META,
        ),
      );
      const kotlin = await run(tenantA, () =>
        rowset.createSkill(
          emp.id,
          { name: "Kotlin", level: "beginner" },
          a,
          META,
        ),
      );
      const kubenate = await run(tenantA, () =>
        rowset.createSkill(
          emp.id,
          { name: "Kubernate", level: "beginner" },
          a,
          META,
        ),
      );
      // A far-off merge — the redirect leg for a non-matching query.
      await run(tenantA, () =>
        catalog.mergeSkill(
          kubenate.item.skillId,
          kubernetes.item.skillId,
          a,
          META,
        ),
      );
      for (const id of [kubeflow.item.skillId, kotlin.item.skillId]) {
        const promoted = await run(tenantA, () =>
          catalog.promoteSkill(id, a, META),
        );
        expect(promoted.item.isDefault).toBe(true);
      }

      const suggestions = await run(tenantA, () =>
        catalog.suggestSkills("kuber", a),
      );
      const kinds = suggestions.items.map((i) => i.kind);
      // The matching default leads; the UNRELATED promoted row no
      // longer floods the bucket (score-filtered when q is typed).
      expect(
        suggestions.items.some(
          (i) => i.kind === "default" && i.name === "Kubeflow",
        ),
      ).toBe(true);
      expect(
        suggestions.items.some(
          (i) => i.kind === "default" && i.name === "Kotlin",
        ),
      ).toBe(false);
      expect(
        suggestions.items.some(
          (i) => i.kind === "fuzzy" && i.name === "Kubernetes",
        ),
      ).toBe(true);
      // The archived-merged row surfaces as a redirect — score-matched.
      expect(
        suggestions.items.some(
          (i) =>
            i.kind === "redirect" &&
            i.name === "Kubernate" &&
            i.mergedInto?.name === "Kubernetes",
        ),
      ).toBe(true);
      expect(kinds.indexOf("default")).toBeLessThan(kinds.indexOf("fuzzy"));
      expect(kinds.indexOf("fuzzy")).toBeLessThan(kinds.indexOf("redirect"));
      expect(suggestions.canCreateNew).toBe(true);

      // Empty query — defaults are the picker's content, but nothing
      // typed means no "add anyway" offer.
      const empty = await run(tenantA, () => catalog.suggestSkills("", a));
      expect(empty.canCreateNew).toBe(false);
      expect(
        empty.items.some((i) => i.kind === "default" && i.name === "Kotlin"),
      ).toBe(true);

      const exact = await run(tenantA, () =>
        catalog.suggestSkills("kubernetes", a),
      );
      expect(exact.items[0]!.kind).toBe("exact");
      expect(exact.canCreateNew).toBe(false);
    },
  );

  envIt(
    "the OR read gate — employee:write alone can suggest; neither key denies",
    { timeout: TEST_TIMEOUT },
    async () => {
      const picker = actor(tenantA, {
        permissions: ["employee:write"],
        grants: [grant(["employee:write"])],
      });
      const allowed = await run(tenantA, () =>
        catalog.suggestSkills("kuber", picker),
      );
      expect(Array.isArray(allowed.items)).toBe(true);
      const denied = actor(tenantA, {
        permissions: ["org:read"],
        grants: [grant(["org:read"])],
      });
      await expectHttpError(
        run(tenantA, () => catalog.suggestSkills("kuber", denied)),
        403,
      );
      await expectHttpError(
        run(tenantA, () => catalog.suggestQualificationTypes("bsc", denied)),
        403,
      );
    },
  );
});

// ── Merge / promote / demote / lifecycle ────────────────────────────

describe("§6 catalog — merge, promote/demote, §10 lifecycle", () => {
  envIt(
    "merge repoints refs + dedupes the collision (max level/years, target wins) + tombstones + archives — one tx",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: e1 } = await hire(tenantA);
      const { item: e2 } = await hire(tenantA);
      const a = actor(tenantA);
      // e1 holds BOTH sides of the merge — the collision case.
      const dup = await run(tenantA, () =>
        rowset.createSkill(
          e1.id,
          { name: "Spreadsheets", level: "expert", yearsOfExperience: 6 },
          a,
          META,
        ),
      );
      const main = await run(tenantA, () =>
        rowset.createSkill(
          e1.id,
          { name: "Excel", level: "beginner", yearsOfExperience: 1 },
          a,
          META,
        ),
      );
      // e2 holds only the merge source.
      await run(tenantA, () =>
        rowset.createSkill(
          e2.id,
          { name: "spreadsheets", level: "intermediate" },
          a,
          META,
        ),
      );

      const merged = await run(tenantA, () =>
        catalog.mergeSkill(dup.item.skillId, main.item.skillId, a, META),
      );
      expect(merged.item.mergedSkillId).toBe(main.item.skillId);
      expect(merged.item.deletedAt).not.toBeNull();
      expect(merged.item.active).toBe(false);

      // e1: the collision deduped to ONE row — the target, at max().
      const e1Skills = await run(tenantA, () => rowset.listSkills(e1.id, a));
      expect(e1Skills.items).toHaveLength(1);
      expect(e1Skills.items[0]!.skillId).toBe(main.item.skillId);
      expect(e1Skills.items[0]!.level).toBe("expert");
      expect(e1Skills.items[0]!.yearsOfExperience).toBe(6);
      // e2: repointed to the target.
      const e2Skills = await run(tenantA, () => rowset.listSkills(e2.id, a));
      expect(e2Skills.items[0]!.skillId).toBe(main.item.skillId);

      // Re-typing the archived name redirects ONE hop to the target —
      // zero new catalog rows.
      const before = await run(tenantA, () =>
        catalogRepo.withTx((tx) => catalogRepo.listSkills(tx)),
      );
      const e3 = (await hire(tenantA)).item;
      const redirected = await run(tenantA, () =>
        rowset.createSkill(
          e3.id,
          { name: "Spreadsheets", level: "advanced" },
          a,
          META,
        ),
      );
      expect(redirected.item.skillId).toBe(main.item.skillId);
      const after = await run(tenantA, () =>
        catalogRepo.withTx((tx) => catalogRepo.listSkills(tx)),
      );
      expect(after.length).toBe(before.length);

      // The archived source surfaces as a redirect suggestion.
      const suggestion = await run(tenantA, () =>
        catalog.suggestSkills("spread", a),
      );
      const redirect = suggestion.items.find((i) => i.kind === "redirect");
      expect(redirect?.mergedInto?.id).toBe(main.item.skillId);
    },
  );

  envIt(
    "merge-into-archived FORBIDDEN; self-merge 422s; qualification merge is collision-free (two BScs coexist)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: e } = await hire(tenantA);
      const a = actor(tenantA);
      const s1 = await run(tenantA, () =>
        rowset.createSkill(e.id, { name: "Rust", level: "advanced" }, a, META),
      );
      const s2 = await run(tenantA, () =>
        rowset.createSkill(e.id, { name: "Go", level: "advanced" }, a, META),
      );
      const merged = await run(tenantA, () =>
        catalog.mergeSkill(s1.item.skillId, s2.item.skillId, a, META),
      );
      expect(merged.item.deletedAt).not.toBeNull();
      // Merging INTO the archived row rejects — the pointer resolves one hop.
      const s3 = await run(tenantA, () =>
        rowset.createSkill(e.id, { name: "C++", level: "expert" }, a, META),
      );
      await expectHttpError(
        run(tenantA, () =>
          catalog.mergeSkill(s3.item.skillId, s1.item.skillId, a, META),
        ),
        422,
        CATALOG_ERROR_CODES.CATALOG_MERGE_TARGET_INVALID,
      );
      await expectHttpError(
        run(tenantA, () =>
          catalog.mergeSkill(s2.item.skillId, s2.item.skillId, a, META),
        ),
        422,
        CATALOG_ERROR_CODES.CATALOG_MERGE_TARGET_INVALID,
      );

      // Qualifications: two BScs coexist (no dedupe unique — the merge
      // repoint is collision-free BY DESIGN).
      const q1 = await run(tenantA, () =>
        rowset.createQualification(
          e.id,
          { type: "BSc", title: "Computer Science" },
          a,
          META,
        ),
      );
      const q2 = await run(tenantA, () =>
        rowset.createQualification(
          e.id,
          { type: "bsc", title: "Mathematics" },
          a,
          META,
        ),
      );
      expect(q1.item.qualificationTypeId).toBe(q2.item.qualificationTypeId);
      const quals = await run(tenantA, () =>
        rowset.listQualifications(e.id, a),
      );
      expect(quals.items).toHaveLength(2);

      const degree = await run(tenantA, () =>
        catalogRepo.withTx((tx) =>
          catalogRepo.insertQualificationType(tx, {
            name: "Degree",
            createdBy: a.userId,
          }),
        ),
      );
      const mergedType = await run(tenantA, () =>
        catalog.mergeQualificationType(
          q1.item.qualificationTypeId,
          degree.id,
          a,
          META,
        ),
      );
      expect(mergedType.item.mergedTypeId).not.toBeNull();
      const after = await run(tenantA, () =>
        rowset.listQualifications(e.id, a),
      );
      expect(after.items).toHaveLength(2);
      expect(new Set(after.items.map((q) => q.qualificationTypeId)).size).toBe(
        1,
      );
    },
  );

  envIt(
    "promote/demote flip is_default only — profile reads never filter on it",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: e } = await hire(tenantA);
      const a = actor(tenantA);
      const s = await run(tenantA, () =>
        rowset.createSkill(
          e.id,
          { name: "Rust-tokio", level: "intermediate" },
          a,
          META,
        ),
      );
      const promoted = await run(tenantA, () =>
        catalog.promoteSkill(s.item.skillId, a, META),
      );
      expect(promoted.item.isDefault).toBe(true);
      // The employee row still reads the same — is_default never gates display.
      const read = await run(tenantA, () =>
        rowset.getSkill(e.id, s.item.id, a),
      );
      expect(read.item.name).toBe("Rust-tokio");
      const demoted = await run(tenantA, () =>
        catalog.demoteSkill(s.item.skillId, a, META),
      );
      expect(demoted.item.isDefault).toBe(false);
      const readAgain = await run(tenantA, () =>
        rowset.getSkill(e.id, s.item.id, a),
      );
      expect(readAgain.item.name).toBe("Rust-tokio");
    },
  );

  envIt(
    "§10 lifecycle — referenced catalog row 409s archive (merge-first); after merge it archives; purge needs reason; hard-delete is privilege+zero-refs gated",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: e } = await hire(tenantA);
      const a = actor(tenantA);
      const s = await run(tenantA, () =>
        rowset.createSkill(
          e.id,
          { name: "Terraform", level: "expert" },
          a,
          META,
        ),
      );
      // Referenced → archive is a 409 merge-first gate (RESTRICT backs it).
      await expectHttpError(
        run(tenantA, () => catalog.archive("skills", s.item.skillId, a, META)),
        409,
        CATALOG_ERROR_CODES.CATALOG_REFERENCED,
      );

      const target = await run(tenantA, () =>
        rowset.createSkill(
          e.id,
          { name: "Pulumi", level: "advanced" },
          a,
          META,
        ),
      );
      await run(tenantA, () =>
        catalog.mergeSkill(s.item.skillId, target.item.skillId, a, META),
      );
      // Unreferenced now — archive lands (idempotent no-op post-merge: the
      // merge already archived it, so a second archive is an invalid transition).
      await expectHttpError(
        run(tenantA, () => catalog.archive("skills", s.item.skillId, a, META)),
        409,
        CATALOG_ERROR_CODES.CATALOG_INVALID_TRANSITION,
      );

      // Purge needs a reason; restore/unpurge follow the profile.
      await expectHttpError(
        run(tenantA, () =>
          catalog.purge("skills", s.item.skillId, { reason: "  " }, a, META),
        ),
        422,
        CATALOG_ERROR_CODES.CATALOG_PURGE_REASON_REQUIRED,
      );
      const purged = await run(tenantA, () =>
        catalog.purge(
          "skills",
          s.item.skillId,
          { reason: "catalog cleanup" },
          a,
          META,
        ),
      );
      expect(purged.item.purgedAt).not.toBeNull();

      // Hard-delete the merged-away row — zero refs + permission → gone.
      const deleted = await run(tenantA, () =>
        catalog.hardDelete("skills", s.item.skillId, a, META),
      );
      expect(deleted.item.deleted).toBe(true);
      const gone = await run(tenantA, () =>
        catalogRepo.withTx((tx) =>
          catalogRepo.findSkillById(tx, s.item.skillId),
        ),
      );
      expect(gone).toBeUndefined();

      // Restore on an uncontested archived row works end-to-end.
      const solo = await run(tenantA, () =>
        rowset.createSkill(
          e.id,
          { name: "Ansible", level: "beginner" },
          a,
          META,
        ),
      );
      await run(tenantA, () => rowset.deleteSkill(e.id, solo.item.id, a, META));
      const archived = await run(tenantA, () =>
        catalog.archive("skills", solo.item.skillId, a, META),
      );
      expect(archived.item.deletedAt).not.toBeNull();
      // The namespace released: re-typing the archived name creates a
      // FRESH live row (archived-without-merge never redirects).
      const retyped = await run(tenantA, () =>
        rowset.createSkill(e.id, { name: "ansible", level: "expert" }, a, META),
      );
      expect(retyped.item.skillId).not.toBe(solo.item.skillId);
      // Restoring now collides with the re-claimed name — the live
      // partial unique is the honest backstop, surfaced as the domain
      // 409 (never a raw 23505).
      await expectHttpError(
        run(tenantA, () =>
          catalog.restore("skills", solo.item.skillId, a, META),
        ),
        409,
        CATALOG_ERROR_CODES.CATALOG_INVALID_TRANSITION,
      );
      // A clean restore lands end-to-end — drop the employee row so the
      // re-typed catalog row is unreferenced, archive it, restore it.
      await run(tenantA, () =>
        rowset.deleteSkill(e.id, retyped.item.id, a, META),
      );
      await run(tenantA, () =>
        catalog.archive("skills", retyped.item.skillId, a, META),
      );
      const restored = await run(tenantA, () =>
        catalog.restore("skills", retyped.item.skillId, a, META),
      );
      expect(restored.item.deletedAt).toBeNull();
      expect(restored.item.active).toBe(true);
    },
  );

  envIt(
    "restore audit records the merge-pointer removal ONLY when it happened — tombstone restore lists mergedSkillId, never-merged restore writes no phantom field",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: e } = await hire(tenantA);
      const a = actor(tenantA);

      // A merged tombstone restored: the audit must record the
      // pointer's removal — `mergedSkillId` in changedFields, null in
      // newValues, the dropped target in previousValues.
      const src = await run(tenantA, () =>
        rowset.createSkill(e.id, { name: "Webpack", level: "expert" }, a, META),
      );
      const dst = await run(tenantA, () =>
        rowset.createSkill(e.id, { name: "Vite", level: "advanced" }, a, META),
      );
      // Drop the employee rows so both catalog rows are unreferenced.
      await run(tenantA, () => rowset.deleteSkill(e.id, src.item.id, a, META));
      await run(tenantA, () => rowset.deleteSkill(e.id, dst.item.id, a, META));
      await run(tenantA, () =>
        catalog.mergeSkill(src.item.skillId, dst.item.skillId, a, META),
      );
      const revived = await run(tenantA, () =>
        catalog.restore("skills", src.item.skillId, a, META),
      );
      const revivedSkill = revived.item as SkillDto;
      expect(revivedSkill.deletedAt).toBeNull();
      expect(revivedSkill.mergedSkillId).toBeNull();

      const logs = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      const tombstoneRestore = logs.findLast(
        (l) => l.action === "skill.restored" && l.entityId === src.item.skillId,
      );
      expect(tombstoneRestore).toBeDefined();
      const tombFields = tombstoneRestore!.changedFields as string[];
      expect(tombFields).toContain("deletedAt");
      expect(tombFields).toContain("mergedSkillId");
      const tombNew = tombstoneRestore!.newValues as Record<string, unknown>;
      expect(tombNew.mergedSkillId).toBeNull();
      const tombPrev = tombstoneRestore!.previousValues as Record<
        string,
        unknown
      >;
      expect(tombPrev.mergedSkillId).toBe(dst.item.skillId);

      // The qualification-type twin: a merged type restored records
      // mergedTypeId the same way (both descriptors declare the field).
      const qsrc = await run(tenantA, () =>
        catalogRepo.withTx((tx) =>
          catalogRepo.insertQualificationType(tx, {
            name: "Audit Type Src",
            createdBy: a.userId,
          }),
        ),
      );
      const qdst = await run(tenantA, () =>
        catalogRepo.withTx((tx) =>
          catalogRepo.insertQualificationType(tx, {
            name: "Audit Type Dst",
            createdBy: a.userId,
          }),
        ),
      );
      await run(tenantA, () =>
        catalog.mergeQualificationType(qsrc.id, qdst.id, a, META),
      );
      await run(tenantA, () =>
        catalog.restore("qualification-types", qsrc.id, a, META),
      );
      const logs2 = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      const qRestore = logs2.findLast(
        (l) =>
          l.action === "qualification-type.restored" && l.entityId === qsrc.id,
      );
      expect(qRestore).toBeDefined();
      expect(qRestore!.changedFields as string[]).toContain("mergedTypeId");
      expect(
        (qRestore!.newValues as Record<string, unknown>).mergedTypeId,
      ).toBeNull();
      expect(
        (qRestore!.previousValues as Record<string, unknown>).mergedTypeId,
      ).toBe(qdst.id);

      // A never-merged row: archive + restore writes NO phantom
      // mergedSkillId change — the field is absent, not reported null.
      const plain = await run(tenantA, () =>
        rowset.createSkill(
          e.id,
          { name: "Parcel", level: "beginner" },
          a,
          META,
        ),
      );
      await run(tenantA, () =>
        rowset.deleteSkill(e.id, plain.item.id, a, META),
      );
      await run(tenantA, () =>
        catalog.archive("skills", plain.item.skillId, a, META),
      );
      await run(tenantA, () =>
        catalog.restore("skills", plain.item.skillId, a, META),
      );
      const logs3 = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      const plainRestore = logs3.findLast(
        (l) =>
          l.action === "skill.restored" && l.entityId === plain.item.skillId,
      );
      expect(plainRestore).toBeDefined();
      const plainFields = plainRestore!.changedFields as string[];
      expect(plainFields).toContain("deletedAt");
      expect(plainFields).not.toContain("mergedSkillId");
      expect(
        (plainRestore!.newValues as Record<string, unknown>).mergedSkillId,
      ).toBeUndefined();

      // Same phantom check for the qualification-type twin — a
      // never-merged type's restore must not log mergedTypeId either.
      const qplain = await run(tenantA, () =>
        catalogRepo.withTx((tx) =>
          catalogRepo.insertQualificationType(tx, {
            name: "Audit Type Plain",
            createdBy: a.userId,
          }),
        ),
      );
      await run(tenantA, () =>
        catalog.archive("qualification-types", qplain.id, a, META),
      );
      await run(tenantA, () =>
        catalog.restore("qualification-types", qplain.id, a, META),
      );
      const logs4 = await run(tenantA, () =>
        orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)),
      );
      const qPlainRestore = logs4.findLast(
        (l) =>
          l.action === "qualification-type.restored" &&
          l.entityId === qplain.id,
      );
      expect(qPlainRestore).toBeDefined();
      expect(qPlainRestore!.changedFields as string[]).not.toContain(
        "mergedTypeId",
      );
      expect(
        (qPlainRestore!.newValues as Record<string, unknown>).mergedTypeId,
      ).toBeUndefined();
    },
  );

  envIt(
    "employee qualification requires a type — and a fresh qualification type reuses the seeded vocab's live row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { item: e } = await hire(tenantB);
      const a = actor(tenantB);
      // "BSc" is in the seeded vocab → attaches the seeded row, never a new one.
      const q = await run(tenantB, () =>
        rowset.createQualification(
          e.id,
          { type: "bsc", title: "Software Engineering" },
          a,
          META,
        ),
      );
      const seededRow = await run(tenantB, () =>
        catalogRepo.withTx((tx) =>
          catalogRepo.findLiveQualificationTypeByNormalized(tx, "bsc"),
        ),
      );
      expect(q.item.qualificationTypeId).toBe(seededRow!.id);
      expect(q.item.type).toBe("BSc");
      const typeCount = await run(tenantB, () =>
        catalogRepo.withTx((tx) => catalogRepo.listQualificationTypes(tx)),
      );
      expect(typeCount).toHaveLength(8); // zero new rows for a seeded name
    },
  );
});
