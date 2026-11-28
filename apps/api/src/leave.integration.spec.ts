import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { ExecutionContext, INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { connectErasure } from "@myofficehrm/db-business";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { LeaveController } from "./hrm/leave/leave.controller.js";
import {
  leavePolicyCreateBody,
  leaveTypePatchBody,
  parseBody,
} from "./hrm/leave/leave.dto.js";
import { LEAVE_ERROR_CODES } from "./hrm/leave/leave.errors.js";
import {
  LeaveService,
  type LeaveRequestMeta,
} from "./hrm/leave/leave.service.js";
import { OrgService } from "./hrm/org/org.service.js";
import { AuthGuard } from "./shared/auth/auth.guard.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { AuthTokenService } from "./shared/auth/auth.tokens.js";
import { REQUIRED_PERMISSIONS_KEY } from "./shared/auth/decorators.js";
import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import type { UserRow } from "./shared/auth/rows.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import {
  LeaveRepository,
  SEED_SYSADMIN_ROLE_KEY,
} from "./shared/leave/leave.repository.js";
import { OrgRepository } from "./shared/org/org.repository.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";

/**
 * Leave admin acceptance suite (P3-T2 — leave.md §2/§3/§10.1, `03`
 * §10, `02` §10, `13` §5): every acceptance line has a case —
 *
 *  • §10's four-state transition set on LeaveType (archive/restore/
 *    purge/unpurge + the privilege-gated hard delete), the FOREVER
 *    code-reservation colliding from every lifecycle state, and the
 *    §10 view partition (`purged` sysadmin-role-gated);
 *  • the frozen axes (§2.2's recorded ruling — `code` immutable by
 *    shape, `unit` rejecting once referenced);
 *  • §2.1's active-reference rule (inactive/archived type rejects a
 *    new policy; eligibility `legalEntityIds` resolve to live
 *    LegalEntity rows only);
 *  • §3.1's succession — a mid-flight POST closes the live open-ended
 *    window at the new `effectiveFrom` in ONE tx (audited BOTH sides),
 *    every other window overlap → `LEAVE_POLICY_OVERLAP`, concurrent
 *    POSTs serialize on the per-type advisory lock (proven by holding
 *    the same `hashtext(tenant|type)` lock owner-side), and a
 *    different type never queues;
 *  • PATCH-as-window-close — live early-close works, future-window
 *    end-reshapes (bounded AND null→open-ended) work under non-overlap,
 *    criteria/rate keys → `VALIDATION_FAILED` naming §3.1, closed
 *    windows are history;
 *  • write-side serialization under the locks — a type archived while
 *    a POST queues rejects on the FOR UPDATE re-read; eligibility
 *    `legalEntityIds` lock FOR NO KEY UPDATE in ONE sorted read
 *    (ORDER BY feeds LockRows — sorted acquisition, not scan order).
 *    The level is proven against the exact lock the distinction
 *    turns on: a held FOR KEY SHARE (the reparent's implicit self-FK
 *    parent check) COEXISTS with the read where FOR UPDATE would
 *    queue; the full reparent lock set {child FOR UPDATE + parent
 *    KEY SHARE} never deadlocks on UNSORTED input; and the sort is
 *    proven by a conflicting parent write that MUST deadlock (an
 *    unsorted impl leaves the parent free). `pg_locks` xid-wait
 *    checkpoints prove each queued tx is stopped on the owner-held
 *    row: a queued write sees a committed delete, a queued delete
 *    counts a policy that commits mid-wait (the JSONB value-ref
 *    posture);
 *  • wire-level rejects — malformed cursors (uuid + impossible date),
 *    the `9999-12-31` sentinel as a business date;
 *  • the §3.3 eligibility grammar — unknown keys/bad types/dangling
 *    entity ids → `VALIDATION_FAILED`;
 *  • the real `AuthGuard` deny matrix on REAL `LeaveController`
 *    handler metadata (admin leave:* keys pass; manager/self deny on
 *    every verb; `hardDelete`/`unpurge` deliberately undecorated);
 *  • cross-tenant RLS invisibility.
 *
 * DB-gated on THREE URLs: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL
 * (the api pools) + MIGRATION_DATABASE_URL — the owner-tier client the
 * `leave_policies` teardown and the advisory-lock probe need
 * (`app_runtime` holds no DELETE on `leave_policies`; the grant
 * posture itself bars a repository fixture seam — `erasure.ts`'s
 * `connectErasure` is the erase spec's own answer). KMS self-provides
 * a scratch KEK like the erase spec (the proof executes wherever the
 * DB gate holds — never gated on a real KMS).
 *
 * Lives at src root, NOT beside the module — `hrm/` elements may not
 * import `@myofficehrm/db-business`, and this spec needs the
 * owner-tier `connectErasure` seam (the erase spec's placement
 * precedent). Fixtures: two random tenant ids per run; teardown drops
 * auth rows via the repo seams, org rows via `purgeOrgData`, types
 * via `deleteLeaveTypes`, and policies via the owner client.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
if (DB && !process.env.KMS_MASTER_KEY) {
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
}
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();

let app: INestApplicationContext;
let context: TenantContext;
let leave: LeaveService;
let org: OrgService;
let leaveRepo: LeaveRepository;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;
let tokens: AuthTokenService;
let guard: AuthGuard;
let owner: Awaited<ReturnType<typeof connectErasure>> | undefined;

// Fixture bookkeeping for teardown.
const seededUserIds: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];

/**
 * SharedModule runs `validateEnv` at MODULE-EVAL time — the module tree
 * is imported lazily so env-free runs (`pnpm test` without DB) gate on
 * `envIt` instead of throwing at import.
 */
async function bootLeaveContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("./shared/shared.module.js"),
    import("./hrm/hrm.module.js"),
  ]);
  // Global like the prod CryptoModule — the in-memory key store over
  // the real env KEK satisfies SharedModule's DEK consumers (the org
  // spec's SpecCryptoModule shape).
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
    imports: [SharedModule, HrmModule, SpecCryptoModule],
  })
  class TestLeaveModule {}
  const ctx = await NestFactory.createApplicationContext(TestLeaveModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run({ tenantId: tenantId as TenantId, source: "job" }, fn);
}

const META: LeaveRequestMeta = {
  ip: "203.0.113.42",
  userAgent: "leave-spec/1.0",
  requestId: randomUUID(),
};

/** Spec actor — the audit row binds `actor.userId`, so it must be a
 *  real uuid; the row needn't exist (actor ids are value refs).
 *  Defaults to the FULL leave key set so writes/lifecycle paths stay
 *  reachable; `extra` overrides permissions/roles for the gate tests. */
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
      "leave:read",
      "leave:write",
      "leave:archive",
      "leave:restore",
      "leave:purge",
      "leave:hard-delete",
    ],
  );
  return {
    userId: (extra.userId ?? randomUUID()) as UserId,
    sessionId: randomUUID() as SessionId,
    tenantId: tenantId as TenantId,
    user: {
      email: "leave-spec@example.invalid",
      displayName: "Leave Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(extra.roles ?? []),
    scope: {
      grants: extra.grants ?? [
        {
          roleKey: "spec",
          keys: permissions,
          scopeDepartmentId: null,
          scopeLocationId: null,
          scopeManagerId: null,
          scopeGroupId: null,
        },
      ],
    },
  };
}

/** The sysadmin actor — §10's role-gated paths (purged view, unpurge,
 *  the hard-delete privilege prong) bind this role key. */
function sysadmin(tenantId: string): AuthPrincipal {
  return actor(tenantId, { roles: [SEED_SYSADMIN_ROLE_KEY] });
}

function errorCode(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

/** Catches and asserts HttpException status (+ optional canon code). */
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

/** The lock-WAIT checkpoint: polls `pg_locks` until a NON-owner
 *  session is waiting on the owner's transaction (`locktype =
 *  'transactionid'`, `granted = false`) — how Postgres records a
 *  row-lock wait: the blocked FOR-read or DELETE sleeps on the
 *  HOLDER's xid, not on a tuple lock. While the owner's tx holds
 *  exactly the contested row, an xid waiter IS proof the other tx is
 *  stopped at that row — "unsettled" alone can't tell where. Runs
 *  inside the owner's open tx; `txid_current()` reads the xid the
 *  lock reads already assigned. */
async function waitForLockWaiter(timeoutMs = 4000): Promise<void> {
  const { rows } = await owner!.query("SELECT txid_current() AS xid");
  const xid = (rows[0] as { xid: string }).xid;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const waiting = await owner!.query(
      `SELECT 1 FROM pg_locks
        WHERE locktype = 'transactionid' AND transactionid = $1
          AND granted = false AND pid <> pg_backend_pid()
        LIMIT 1`,
      [xid],
    );
    if (waiting.rows.length > 0) return;
    if (Date.now() > deadline) {
      throw new Error(
        `no session waited on the owner tx (xid ${xid}) in ${timeoutMs}ms`,
      );
    }
    await new Promise((r) => setTimeout(r, 60));
  }
}

/** A mock ExecutionContext carrying a bare request for the real guard. */
function guardCtx(
  request: Record<string, unknown>,
  handler?: (...args: never[]) => unknown,
): ExecutionContext {
  return {
    getHandler: () => handler ?? (() => {}),
    getClass: () => LeaveController,
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

/** Unique-per-run code so same-tenant unique checks never collide. */
const code = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

/** Today-relative ISO date — the PATCH legality classes ("live"/
 *  "future"/"closed") are computed off `businessToday()`, so fixtures
 *  that name a class must move with the clock (a literal `2026-12-31`
 *  silently becomes "closed" the day after — the test then fails on
 *  unchanged behavior). */
const day = (offsetDays: number): string =>
  new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

async function seedType(
  tenantId: string,
  extra: {
    unit?: "day" | "hour";
    active?: boolean;
    paid?: boolean;
    allowNegativeBalance?: boolean;
  } = {},
  seedActor?: AuthPrincipal,
) {
  const created = await run(tenantId, () =>
    leave.createType(
      { code: code("LT"), name: `Type ${code("T")}`, ...extra },
      seedActor ?? actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function seedPolicy(
  tenantId: string,
  leaveTypeId: string,
  extra: {
    effectiveFrom?: string;
    effectiveTo?: string | null;
    name?: string;
    accrualRate?: number;
    accrualFrequency?: "none" | "monthly" | "yearly" | "perPeriod";
    eligibility?: {
      legalEntityIds?: string[];
      minTenureDays?: number;
      employmentTypes?: string[];
    } | null;
  } = {},
) {
  const created = await run(tenantId, () =>
    leave.createPolicy(
      {
        leaveTypeId,
        name: `Policy ${code("P")}`,
        effectiveFrom: "2025-01-01",
        ...extra,
      },
      actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function seedEntity(tenantId: string, active = true) {
  const created = await run(tenantId, () =>
    org.createLegalEntity(
      {
        name: `Entity ${code("E")}`,
        code: code("ENT"),
        country: "LK",
        currencyCode: "LKR",
        timezone: "Asia/Colombo",
        active,
      },
      actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function auditLog(tenantId: string) {
  return run(tenantId, () => orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)));
}

// ── Deny-matrix fixture: a real user + session + signed access token,
//    minted entirely through the shared seams. ──────────────────────

async function seedUserAndToken(
  tenantId: string,
): Promise<{ user: UserRow; accessToken: string }> {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      passwordHash: "spec-not-a-login",
      displayName: "Leave Spec User",
      status: "active",
      emailVerifiedAt: new Date(),
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  const session = await run(tenantId, () =>
    authRepo.createSession({
      id: randomUUID(),
      userId: user.id,
      refreshTokenHash: tokens.hashToken(randomUUID()),
      lastUsedAt: new Date(),
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    }),
  );
  const accessToken = await tokens.signAccessToken({
    sub: user.id,
    sid: session.id,
    tid: tenantId,
  });
  return { user, accessToken };
}

async function grantPermission(
  tenantId: string,
  userId: string,
  key: string,
): Promise<void> {
  const role = await run(tenantId, () =>
    authRepo.createRole({ key: `spec-${key}`, name: `Spec ${key}` }),
  );
  seededRoleIds.push(role.id);
  const permission = await run(tenantId, () =>
    authRepo.createPermission({ key }),
  );
  seededPermissionIds.push(permission.id);
  await run(tenantId, async () => {
    await authRepo.grantPermissionToRole(role.id, permission.id);
    await authRepo.assignUserRole({ userId, roleId: role.id });
  });
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.AUTH_TOTP_ENCRYPTION_KEY ??= "ab".repeat(32);
  process.env.KMS_MASTER_KEY ??= "ab".repeat(32);
  app = await bootLeaveContext();
  context = app.get(TenantContext);
  leave = app.get(LeaveService);
  org = app.get(OrgService);
  leaveRepo = app.get(LeaveRepository);
  orgRepo = app.get(OrgRepository);
  authRepo = app.get(AuthRepository);
  tokens = app.get(AuthTokenService);
  guard = app.get(AuthGuard);
  owner = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
});

afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of [tenantA, tenantB]) {
      // `leave_policies` teardown FIRST — the owner-tier client under
      // the same tenant GUC the RLS policy reads (FORCE applies to the
      // owner too; the UPDATE(effective_to)-only grant bars the
      // app_runtime path), and the RESTRICT FK means types can't die
      // while their windows stand.
      await owner!.query("BEGIN");
      await owner!.query(
        "SELECT set_config('app.current_tenant_id', $1, true)",
        [tenantId],
      );
      await owner!.query(
        "DELETE FROM business.leave_policies WHERE tenant_id = $1",
        [tenantId],
      );
      await owner!.query("COMMIT");
      await run(tenantId, async () => {
        for (const { tenantId: t, userId } of seededUserIds) {
          if (t === tenantId) await authRepo.deleteUser(userId);
        }
        for (const id of seededRoleIds) await authRepo.deleteRole(id);
        for (const id of seededPermissionIds) {
          await authRepo.deletePermission(id);
        }
        // Fixture-only seams — product code can never hard-delete
        // org rows.
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
        await leaveRepo.withTx((tx) => leaveRepo.deleteLeaveTypes(tx));
        await authRepo.deleteAllEvents();
      });
    }
  } finally {
    await owner?.end();
    await app.close();
  }
});

// ────────────────────────────────────────────────────────────────────

describe("leave types — §2 CRUD + the forever code-reservation", () => {
  envIt(
    "create/list/get happy path; writes land same-tx audit rows",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const created = await seedType(tenantA, { unit: "hour", paid: false });
      expect(created.unit).toBe("hour");
      expect(created.active).toBe(true);

      const fetched = await run(tenantA, () => leave.getType(created.id));
      expect(fetched.code).toBe(created.code);

      const listed = await run(tenantA, () => leave.listTypes({}, a));
      expect(listed.items.some((t) => t.id === created.id)).toBe(true);

      const patched = await run(tenantA, () =>
        leave.updateType(created.id, { name: "Renamed" }, a, META),
      );
      expect(patched.item.name).toBe("Renamed");

      const logs = await auditLog(tenantA);
      for (const action of ["leave.type.created", "leave.type.updated"]) {
        expect(
          logs.some((r) => r.action === action && r.entityId === created.id),
          `audit row ${action} for ${created.id}`,
        ).toBe(true);
      }
    },
  );

  envIt(
    "cursor pagination pages the catalog deterministically",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      for (let i = 0; i < 3; i++) await seedType(tenantA);
      const page1 = await run(tenantA, () => leave.listTypes({ limit: 2 }, a));
      expect(page1.items.length).toBe(2);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await run(tenantA, () =>
        leave.listTypes({ limit: 2, cursor: page1.nextCursor! }, a),
      );
      expect(
        page2.items.every((t) => !page1.items.some((p) => p.id === t.id)),
      ).toBe(true);
    },
  );

  envIt(
    "code is reserved FOREVER — archived AND purged holders still collide",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const raw = `lt-${randomUUID().slice(0, 8)}`;
      const created = await run(tenantA, () =>
        leave.createType({ code: raw, name: "First" }, a, META),
      );

      // Live holder — case-variant collides (server-side normalization
      // is the generated column's own upper(btrim()) rule).
      await expectHttpError(
        run(tenantA, () =>
          leave.createType(
            { code: ` ${raw.toUpperCase()} `, name: "Dup" },
            a,
            META,
          ),
        ),
        409,
        LEAVE_ERROR_CODES.LEAVE_TYPE_CODE_IN_USE,
      );

      // Archived holder — the forever-reservation still owns the code.
      await run(tenantA, () => leave.archiveType(created.item.id, a, META));
      const archivedErr = await run(tenantA, () =>
        leave
          .createType({ code: raw, name: "Dup" }, a, META)
          .catch((e: unknown) => e),
      );
      expect(archivedErr).toBeInstanceOf(HttpException);
      expect(errorCode(archivedErr)).toBe(
        LEAVE_ERROR_CODES.LEAVE_TYPE_CODE_IN_USE,
      );
      expect((archivedErr as HttpException).getResponse()).toMatchObject({
        details: { holderState: "archived" },
      });

      // Purged holder — same collision, the state names itself.
      await run(tenantA, () =>
        leave.purgeType(created.item.id, "retention", a, META),
      );
      const purgedErr = await run(tenantA, () =>
        leave
          .createType({ code: raw, name: "Dup" }, a, META)
          .catch((e: unknown) => e),
      );
      expect(errorCode(purgedErr)).toBe(
        LEAVE_ERROR_CODES.LEAVE_TYPE_CODE_IN_USE,
      );
      expect((purgedErr as HttpException).getResponse()).toMatchObject({
        details: { holderState: "purged" },
      });
    },
  );

  envIt(
    "code is immutable after create — a code-carrying PATCH is a §10 shape reject",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const parsed = leaveTypePatchBody.safeParse({ code: "NEWCODE" });
      expect(parsed.success).toBe(false);
      expect(parseBody.bind(null, leaveTypePatchBody, { code: "X" })).toThrow(
        HttpException,
      );
      // The LeaveTypePatch type omits `code` — a legitimate patch
      // leaves it untouched (verbatim, not re-normalized).
      const patched = await run(tenantA, () =>
        leave.updateType(t.id, { name: "Renamed" }, a, META),
      );
      expect(patched.item.code).toBe(t.code);
    },
  );

  envIt(
    "unit is PATCH-able while unreferenced, frozen once a policy exists (§2.2)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const free = await seedType(tenantA, { unit: "day" });
      const moved = await run(tenantA, () =>
        leave.updateType(free.id, { unit: "hour" }, a, META),
      );
      expect(moved.item.unit).toBe("hour");

      const bound = await seedType(tenantA, { unit: "day" });
      await seedPolicy(tenantA, bound.id, { effectiveFrom: "2025-01-01" });
      await expectHttpError(
        run(tenantA, () =>
          leave.updateType(bound.id, { unit: "hour" }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );
      // Re-stating the SAME unit is a no-op, not a freeze violation.
      const noop = await run(tenantA, () =>
        leave.updateType(bound.id, { unit: "day", name: "Renamed" }, a, META),
      );
      expect(noop.item.unit).toBe("day");
    },
  );

  envIt(
    "§2.1 — active=false deactivation flags existing references; new policy writes reject on inactive/archived types",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // Deactivating a referenced type is allowed + flagged — existing
      // references stay valid history.
      const off = await run(tenantA, () =>
        leave.updateType(t.id, { active: false }, a, META),
      );
      expect(off.item.active).toBe(false);
      expect(off.warnings?.length).toBeGreaterThan(0);

      // §2.1's write-side rule — the type accepts no NEW references.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "N", effectiveFrom: "2030-01-01" },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
      );

      // An ARCHIVED type rejects the same write the same way.
      const t2 = await seedType(tenantA);
      await run(tenantA, () => leave.archiveType(t2.id, a, META));
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t2.id, name: "N", effectiveFrom: "2030-01-01" },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
      );
    },
  );
});

describe("leave type lifecycle — §10 four-state transition set", () => {
  envIt(
    "archive → restore → purge → unpurge → restore walks the whole matrix; states + audits land",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);

      const archived = await run(tenantA, () =>
        leave.archiveType(t.id, a, META),
      );
      expect(archived.item.deletedAt).not.toBeNull();
      expect(archived.item.active).toBe(false);
      // Re-archive is a transition violation, not a no-op.
      await expectHttpError(
        run(tenantA, () => leave.archiveType(t.id, a, META)),
        409,
        LEAVE_ERROR_CODES.LEAVE_INVALID_TRANSITION,
      );

      // The archived row stays PATCH-able for history corrections —
      // but its `active` flag moves only through restore.
      const corrected = await run(tenantA, () =>
        leave.updateType(t.id, { name: "Corrected" }, a, META),
      );
      expect(corrected.item.name).toBe("Corrected");
      await expectHttpError(
        run(tenantA, () => leave.updateType(t.id, { active: true }, a, META)),
        409,
        LEAVE_ERROR_CODES.LEAVE_INVALID_TRANSITION,
      );

      const restored = await run(tenantA, () =>
        leave.restoreType(t.id, a, META),
      );
      expect(restored.item.deletedAt).toBeNull();
      expect(restored.item.active).toBe(true);

      await run(tenantA, () => leave.archiveType(t.id, a, META));
      // Purge needs the reason — blank rejects with the domain code.
      await expectHttpError(
        run(tenantA, () => leave.purgeType(t.id, "   ", a, META)),
        422,
        LEAVE_ERROR_CODES.LEAVE_PURGE_REASON_REQUIRED,
      );
      const purged = await run(tenantA, () =>
        leave.purgeType(t.id, "retention sweep", a, META),
      );
      expect(purged.item.purgedAt).not.toBeNull();

      // Purged is frozen — even field edits reject.
      await expectHttpError(
        run(tenantA, () => leave.updateType(t.id, { name: "X" }, a, META)),
        409,
        LEAVE_ERROR_CODES.LEAVE_INVALID_TRANSITION,
      );

      // Unpurge is sysadmin-role only, and lands Archived — never Active.
      await expectHttpError(
        run(tenantA, () => leave.unpurgeType(t.id, a, META)),
        403,
        "PERMISSION_DENIED",
      );
      const back = await run(tenantA, () =>
        leave.unpurgeType(t.id, sysadmin(tenantA), META),
      );
      expect(back.item.purgedAt).toBeNull();
      expect(back.item.deletedAt).not.toBeNull();
      expect(back.item.active).toBe(false);

      const logs = await auditLog(tenantA);
      for (const action of [
        "leave.type.archived",
        "leave.type.restored",
        "leave.type.purged",
        "leave.type.unpurged",
      ]) {
        expect(
          logs.some((r) => r.action === action && r.entityId === t.id),
          `audit row ${action}`,
        ).toBe(true);
      }
    },
  );

  envIt(
    "the three §10 views partition exactly — Purged is role-gated, not permission-gated",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const live = await seedType(tenantA);
      const arch = await seedType(tenantA);
      const pur = await seedType(tenantA);
      await run(tenantA, () => leave.archiveType(arch.id, a, META));
      await run(tenantA, () => leave.archiveType(pur.id, a, META));
      await run(tenantA, () => leave.purgeType(pur.id, "view check", a, META));

      const list = await run(tenantA, () => leave.listTypes({}, a));
      const ids = new Set(list.items.map((t) => t.id));
      expect(ids.has(live.id)).toBe(true);
      expect(ids.has(arch.id)).toBe(false);
      expect(ids.has(pur.id)).toBe(false);

      const archived = await run(tenantA, () =>
        leave.listTypes({ view: "archived" }, a),
      );
      const archivedIds = new Set(archived.items.map((t) => t.id));
      expect(archivedIds.has(arch.id)).toBe(true);
      expect(archivedIds.has(pur.id)).toBe(false);
      expect(archivedIds.has(live.id)).toBe(false);

      // Purged rides the ROLE, not a key — a fully-keyed non-sysadmin
      // actor still denies.
      await expectHttpError(
        run(tenantA, () => leave.listTypes({ view: "purged" }, a)),
        403,
        "PERMISSION_DENIED",
      );
      const purged = await run(tenantA, () =>
        leave.listTypes({ view: "purged" }, sysadmin(tenantA)),
      );
      expect(purged.items.some((t) => t.id === pur.id)).toBe(true);
    },
  );

  envIt(
    "hard delete — privilege OR-gate + zero-reference gate; a referenced type gives the domain error, never the FK",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const free = await seedType(tenantA);

      // A non-privileged actor denies FIRST — before reference
      // visibility (a denied actor learns nothing about the graph).
      const nobody = actor(tenantA, {
        permissions: ["leave:read", "leave:write"],
      });
      await expectHttpError(
        run(tenantA, () => leave.hardDeleteType(free.id, nobody, META)),
        403,
        "PERMISSION_DENIED",
      );

      // Referenced → LEAVE_REFERENCED (the RESTRICT FK never fires).
      const bound = await seedType(tenantA);
      await seedPolicy(tenantA, bound.id, { effectiveFrom: "2025-01-01" });
      await expectHttpError(
        run(tenantA, () => leave.hardDeleteType(bound.id, a, META)),
        409,
        LEAVE_ERROR_CODES.LEAVE_REFERENCED,
      );

      // Unreferenced + leave:hard-delete → gone. The creator prong and
      // the sysadmin prong are the other two legs of §10's OR-gate.
      const byKey = await run(tenantA, () =>
        leave.hardDeleteType(free.id, a, META),
      );
      expect(byKey.item).toEqual({ id: free.id, deleted: true });
      await expectHttpError(
        run(tenantA, () => leave.getType(free.id)),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );

      // Creator prong — a principal whose ONLY standing is having
      // created the row (no leave:* keys at all).
      const creatorUserId = randomUUID() as UserId;
      const byCreator = await seedType(
        tenantA,
        {},
        actor(tenantA, { userId: creatorUserId }),
      );
      const creatorActor = actor(tenantA, {
        userId: creatorUserId,
        permissions: [],
      });
      const deleted = await run(tenantA, () =>
        leave.hardDeleteType(byCreator.id, creatorActor, META),
      );
      expect(deleted.item.deleted).toBe(true);

      const byAdmin = await seedType(tenantA);
      const adminDeleted = await run(tenantA, () =>
        leave.hardDeleteType(byAdmin.id, sysadmin(tenantA), META),
      );
      expect(adminDeleted.item.deleted).toBe(true);

      const logs = await auditLog(tenantA);
      expect(
        logs.some(
          (r) =>
            r.action === "leave.type.hardDeleted" && r.entityId === free.id,
        ),
      ).toBe(true);
    },
  );
});

// ────────────────────────────────────────────────────────────────────

describe("leave policies — §3.1 succession + window writes", () => {
  envIt(
    "a mid-flight POST closes the open-ended predecessor at the new effectiveFrom — ONE tx, BOTH sides audited",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const live = await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2025-01-01",
        accrualFrequency: "monthly",
        accrualRate: 1.5,
      });
      expect(live.effectiveTo).toBeNull();

      const next = await run(tenantA, () =>
        leave.createPolicy(
          {
            leaveTypeId: t.id,
            name: "Version 2",
            effectiveFrom: "2026-07-01",
            accrualFrequency: "monthly",
            accrualRate: 2,
          },
          a,
          META,
        ),
      );
      expect(next.item.effectiveTo).toBeNull();

      // The predecessor closed AT the successor's start — the
      // `[from, to)` chain has no gap and no overlap.
      const after = await run(tenantA, () => leave.getPolicy(live.id));
      expect(after.effectiveTo).toBe("2026-07-01");

      // Both sides of the succession ride the trail: the close names
      // its successor, the insert names its predecessor.
      const logs = await auditLog(tenantA);
      const closeRow = logs.find(
        (r) => r.action === "leave.policy.updated" && r.entityId === live.id,
      );
      expect(closeRow).toBeDefined();
      expect(JSON.stringify(closeRow?.newValues)).toContain(next.item.id);
      const createRow = logs.find(
        (r) =>
          r.action === "leave.policy.created" && r.entityId === next.item.id,
      );
      expect(JSON.stringify(createRow?.newValues)).toContain(live.id);
    },
  );

  envIt(
    "overlapping windows → LEAVE_POLICY_OVERLAP; abutting windows stay legal",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // A window starting BEFORE the live open-ended row's start can
      // never absorb the close — hard overlap.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "N", effectiveFrom: "2024-06-01" },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );

      // A bounded window overlapping the live row mid-span — the
      // close rule absorbs only the open-ended predecessor strictly
      // before the new start, and this one's end collides too.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "N",
              effectiveFrom: "2024-06-01",
              effectiveTo: "2026-01-01",
            },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );

      // The same start as the open-ended row — a window can't
      // supersede its own boundary point.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "N", effectiveFrom: "2025-01-01" },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );
    },
  );

  envIt(
    "a bounded-window overlap (not the open-ended predecessor) rejects rather than silently truncating",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const bounded = await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2025-01-01",
        effectiveTo: "2026-12-31",
      });

      // Mid-span of the BOUNDED window — §3.1's PATCH-close is the
      // reshape tool; a POST must not absorb it.
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "N",
              effectiveFrom: "2026-01-01",
            },
            a,
            META,
          ),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );

      // Strictly after the bounded window — legal: the open-ended row
      // it becomes starts 2027+ (a coverage gap is data, not an
      // overlap).
      const future = await run(tenantA, () =>
        leave.createPolicy(
          { leaveTypeId: t.id, name: "V2", effectiveFrom: "2027-01-01" },
          a,
          META,
        ),
      );
      expect(future.item.effectiveTo).toBeNull();
      // The bounded row is untouched — no silent close happened.
      const first = await run(tenantA, () => leave.getPolicy(bounded.id));
      expect(first.effectiveTo).toBe("2026-12-31");
    },
  );

  envIt(
    "concurrent POSTs serialize on the advisory lock — no double-close, no overlapping residue",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // Two mid-flight POSTs racing — whoever wins the lock closes +
      // inserts; the loser then evaluates the NEW window set (a second
      // succession if its window still supersedes, or LEAVE_POLICY_
      // OVERLAP if the winner's close boxed it in). Either way the
      // committed set stays pairwise non-overlapping.
      const results = await Promise.all([
        run(tenantA, () =>
          leave
            .createPolicy(
              {
                leaveTypeId: t.id,
                name: "V-2027",
                effectiveFrom: "2027-01-01",
              },
              a,
              META,
            )
            .then(() => "ok")
            .catch((e: unknown) => errorCode(e)),
        ),
        run(tenantA, () =>
          leave
            .createPolicy(
              {
                leaveTypeId: t.id,
                name: "V-2028",
                effectiveFrom: "2028-01-01",
              },
              a,
              META,
            )
            .then(() => "ok")
            .catch((e: unknown) => errorCode(e)),
        ),
      ]);
      const okCount = results.filter((r) => r === "ok").length;
      const overlapCount = results.filter(
        (r) => r === LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      ).length;
      expect(okCount + overlapCount).toBe(2);
      expect(overlapCount <= 1).toBe(true);

      const windows = await run(tenantA, () =>
        leaveRepo.withTx((tx) => leaveRepo.listLeavePoliciesByType(tx, t.id)),
      );
      // The serialization invariant: pairwise non-overlapping, at most
      // one open-ended — a missed lock would double-close or interleave.
      for (const w1 of windows) {
        for (const w2 of windows) {
          if (w1.id === w2.id) continue;
          const aTo = w1.effectiveTo ?? "9999-12-31";
          const bTo = w2.effectiveTo ?? "9999-12-31";
          const overlaps = w1.effectiveFrom < bTo && w2.effectiveFrom < aTo;
          expect(overlaps, `windows ${w1.id} / ${w2.id} overlap`).toBe(false);
        }
      }
      expect(
        windows.filter((w) => w.effectiveTo === null).length,
      ).toBeLessThanOrEqual(1);
    },
  );

  envIt(
    "the per-type advisory lock — a held hashtext(tenant|type) lock blocks this type's POST but never another type's",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t1 = await seedType(tenantA);
      const t2 = await seedType(tenantA);
      await seedPolicy(tenantA, t1.id, { effectiveFrom: "2025-01-01" });
      await seedPolicy(tenantA, t2.id, { effectiveFrom: "2025-01-01" });

      // Owner-side hold on THE SAME lock key the write path takes —
      // advisory locks are session-global (no RLS involvement).
      await owner!.query("BEGIN");
      await owner!.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
        `${tenantA}|${t1.id}`,
      ]);
      try {
        // The t1 succession queues behind the held lock.
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t1.id,
              name: "Blocked",
              effectiveFrom: "2027-01-01",
            },
            a,
            META,
          ),
        );
        let settled = false;
        void Promise.resolve(pending).then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        await new Promise((r) => setTimeout(r, 500));
        expect(settled, "t1 POST must wait on the advisory lock").toBe(false);

        // A DIFFERENT type's POST doesn't queue — the key is per-type.
        const other = await run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t2.id, name: "Free", effectiveFrom: "2027-01-01" },
            a,
            META,
          ),
        );
        expect(other.item.id).toBeDefined();

        await owner!.query("ROLLBACK");
        const released = await pending;
        expect(released.item.effectiveFrom).toBe("2027-01-01");
      } finally {
        // Belt — an assertion failure above still frees the lock.
        await owner!.query("ROLLBACK").catch(() => {});
      }
    },
  );

  envIt(
    "a type archived while a POST queues behind the advisory lock rejects — the FOR UPDATE re-read, never the stale check",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // Hold the per-type advisory lock owner-side — the POST queues.
      await owner!.query("BEGIN");
      try {
        await owner!.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
          `${tenantA}|${t.id}`,
        ]);
        const pending = run(tenantA, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "Queued", effectiveFrom: "2027-01-01" },
            a,
            META,
          ),
        );
        await new Promise((r) => setTimeout(r, 500));
        // Archive the type while the POST waits — lifecycle writes
        // don't hold the advisory lock, so this commits.
        await run(tenantA, () => leave.archiveType(t.id, a, META));
        await owner!.query("ROLLBACK");
        // The queued POST's post-lock FOR UPDATE read sees the
        // archived type → domain reject, not a stale-check insert.
        await expectHttpError(
          pending,
          422,
          LEAVE_ERROR_CODES.LEAVE_INACTIVE_REFERENCE,
        );
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }
    },
  );

  envIt(
    "PATCH on a live window's criteria → VALIDATION_FAILED naming §3.1; window-close works; extensions reject",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const live = await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2020-01-01",
      });

      // Criteria keys on ANY window class → §3.1 (the grant boundary
      // makes criteria physically unwritable — the 422 is the answer).
      for (const patch of [
        { name: "Renamed" },
        { accrualRate: 5 },
        { effectiveFrom: "2019-01-01" },
        { eligibility: { minTenureDays: 30 } },
      ]) {
        const err = await run(tenantA, () =>
          leave.patchPolicy(live.id, patch, a, META).catch((e: unknown) => e),
        );
        expect(err).toBeInstanceOf(HttpException);
        expect(errorCode(err)).toBe("VALIDATION_FAILED");
        expect(JSON.stringify((err as HttpException).getResponse())).toContain(
          "§3.1",
        );
      }

      // The window-close — the one legal PATCH. Lands + audits.
      const bound = day(365);
      const closed = await run(tenantA, () =>
        leave.patchPolicy(live.id, { effectiveTo: bound }, a, META),
      );
      expect(closed.item.effectiveTo).toBe(bound);
      const logs = await auditLog(tenantA);
      expect(
        logs.some(
          (r) => r.action === "leave.policy.updated" && r.entityId === live.id,
        ),
      ).toBe(true);

      // Clearing a live window to open-ended un-closes the span —
      // an extension → POST supersession, never a PATCH.
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(live.id, { effectiveTo: null }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );

      // The now-bounded live window can't EXTEND — that's a criteria
      // change (a new version → POST).
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(live.id, { effectiveTo: day(400) }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );
      // Shrinking it further is still a legal early-close.
      const shrunk = await run(tenantA, () =>
        leave.patchPolicy(live.id, { effectiveTo: day(180) }, a, META),
      );
      expect(shrunk.item.effectiveTo).toBe(day(180));

      // A window whose end already passed is immutable history (its
      // own type — a closed-window seed can't overlap t's live row).
      const t2 = await seedType(tenantA);
      const past = await seedPolicy(tenantA, t2.id, {
        effectiveFrom: "2020-01-01",
        effectiveTo: "2020-12-31",
      });
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(past.id, { effectiveTo: "2021-06-30" }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );
    },
  );

  envIt(
    "a FUTURE window's end reshapes freely — inside the non-overlap rule",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      // A FUTURE open-ended window — the live window ends before it,
      // so no succession overlap. Dates ride `day()` — the live/
      // future/closed classes move with the clock.
      await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2020-01-01",
        effectiveTo: day(365),
      });
      const future = await seedPolicy(tenantA, t.id, {
        effectiveFrom: day(366),
      });

      // Shrink the future window's end (null → bounded).
      const bounded = await run(tenantA, () =>
        leave.patchPolicy(future.id, { effectiveTo: day(730) }, a, META),
      );
      expect(bounded.item.effectiveTo).toBe(day(730));

      // Extend again — a future window has no "current span" to stay
      // inside; only non-overlap binds.
      const extended = await run(tenantA, () =>
        leave.patchPolicy(future.id, { effectiveTo: day(1095) }, a, META),
      );
      expect(extended.item.effectiveTo).toBe(day(1095));

      // Explicit null CLEARS the end back to open-ended — a legal
      // future reshape with no later sibling in the way.
      const cleared = await run(tenantA, () =>
        leave.patchPolicy(future.id, { effectiveTo: null }, a, META),
      );
      expect(cleared.item.effectiveTo).toBeNull();

      // Extending into a sibling future window → LEAVE_POLICY_OVERLAP.
      // The sibling's POST closes the open-ended future at its start
      // (the one legal succession absorb) — leaving the future
      // bounded and the reshape surface intact.
      const sibling = await seedPolicy(tenantA, t.id, {
        effectiveFrom: day(2000),
        effectiveTo: day(2360),
      });
      expect(sibling.effectiveFrom).toBe(day(2000));
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(future.id, { effectiveTo: day(2010) }, a, META),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );
      // Clearing to open-ended would swallow the sibling window —
      // the same non-overlap rule.
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(future.id, { effectiveTo: null }, a, META),
        ),
        422,
        LEAVE_ERROR_CODES.LEAVE_POLICY_OVERLAP,
      );

      // effectiveTo <= effectiveFrom — shape-invalid anywhere.
      await expectHttpError(
        run(tenantA, () =>
          leave.patchPolicy(future.id, { effectiveTo: day(300) }, a, META),
        ),
        422,
        "VALIDATION_FAILED",
      );
    },
  );

  envIt(
    "policy reads — window-ordered list + type filter + composite cursor",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t1 = await seedType(tenantA);
      const t2 = await seedType(tenantA);
      await seedPolicy(tenantA, t1.id, {
        effectiveFrom: "2020-01-01",
        effectiveTo: "2025-01-01",
      });
      await seedPolicy(tenantA, t1.id, { effectiveFrom: "2025-01-01" });
      await seedPolicy(tenantA, t2.id, { effectiveFrom: "2021-06-01" });

      const all = await run(tenantA, () => leave.listPolicies({}, a));
      expect(all.items.length).toBeGreaterThanOrEqual(3);
      // Window-ordered default — effective_from asc.
      const froms = all.items.map((p) => p.effectiveFrom);
      expect([...froms].sort()).toEqual(froms);

      const filtered = await run(tenantA, () =>
        leave.listPolicies({ leaveTypeId: t1.id }, a),
      );
      expect(filtered.items.every((p) => p.leaveTypeId === t1.id)).toBe(true);
      expect(filtered.items.length).toBe(2);

      const page1 = await run(tenantA, () =>
        leave.listPolicies({ limit: 2 }, a),
      );
      expect(page1.items.length).toBe(2);
      expect(page1.nextCursor).not.toBeNull();
      const page2 = await run(tenantA, () =>
        leave.listPolicies({ limit: 2, cursor: page1.nextCursor! }, a),
      );
      expect(
        page2.items.every((p) => !page1.items.some((x) => x.id === p.id)),
      ).toBe(true);

      // Malformed cursor → 422, never a driver-level cast error.
      await expectHttpError(
        run(tenantA, () => leave.listPolicies({ cursor: "garbage" }, a)),
        422,
        "VALIDATION_FAILED",
      );
      // Format-right-but-impossible date → same 422 (regex alone
      // lets "2026-02-30" through to the `date` cast).
      await expectHttpError(
        run(tenantA, () =>
          leave.listPolicies({ cursor: `2026-02-30~${randomUUID()}` }, a),
        ),
        422,
        "VALIDATION_FAILED",
      );
      // The types list's id-keyset — a non-uuid cursor would reach
      // the `uuid` cast.
      await expectHttpError(
        run(tenantA, () => leave.listTypes({ cursor: "not-a-uuid" }, a)),
        422,
        "VALIDATION_FAILED",
      );
    },
  );
});

describe("leave policies — §3.3 eligibility grammar + shape rules", () => {
  envIt(
    "the rate↔frequency biconditional and the window CHECK surface as 422, never driver-level 500s",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Shape-level — the DTO's superRefine rejects before the service.
      for (const body of [
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
          accrualRate: 1.5, // rate with 'none' frequency — the CHECK's biconditional
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
          accrualFrequency: "monthly", // accruing frequency with NO rate
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-06-01",
          effectiveTo: "2025-06-01", // not strictly after
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
          accrualFrequency: "monthly",
          accrualRate: 1.234, // > 2dp would silently round at numeric(10,2)
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "9999-12-31", // the open-ended sentinel, not a business date
        },
      ]) {
        expect(leavePolicyCreateBody.safeParse(body).success).toBe(false);
      }
      // Legal shapes pass.
      for (const body of [
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
        },
        {
          leaveTypeId: randomUUID(),
          name: "N",
          effectiveFrom: "2025-01-01",
          accrualFrequency: "perPeriod",
          accrualRate: 12.5,
        },
      ]) {
        expect(leavePolicyCreateBody.safeParse(body).success).toBe(true);
      }
    },
  );

  envIt(
    "eligibility — unknown keys, bad types, dangling/inactive legalEntityIds → VALIDATION_FAILED; valid resolves",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const entity = await seedEntity(tenantA);
      const inactive = await seedEntity(tenantA, false);

      // Unknown key — strictObject names the field (a stripped typo
      // would silently change who is eligible).
      expect(
        leavePolicyCreateBody.safeParse({
          leaveTypeId: t.id,
          name: "N",
          effectiveFrom: "2025-01-01",
          eligibility: { legalEntityId: [entity.id] },
        }).success,
      ).toBe(false);

      // Wrong types on a known key.
      expect(
        leavePolicyCreateBody.safeParse({
          leaveTypeId: t.id,
          name: "N",
          effectiveFrom: "2025-01-01",
          eligibility: { minTenureDays: "soon" },
        }).success,
      ).toBe(false);
      expect(
        leavePolicyCreateBody.safeParse({
          leaveTypeId: t.id,
          name: "N",
          effectiveFrom: "2025-01-01",
          eligibility: { legalEntityIds: ["not-a-uuid"] },
        }).success,
      ).toBe(false);

      // Dangling / inactive entity ids — §2.1's rule on config refs.
      for (const ids of [[randomUUID()], [inactive.id]]) {
        const err = await run(tenantA, () =>
          leave
            .createPolicy(
              {
                leaveTypeId: t.id,
                name: "N",
                effectiveFrom: "2030-01-01",
                eligibility: { legalEntityIds: ids },
              },
              a,
              META,
            )
            .catch((e: unknown) => e),
        );
        expect(err).toBeInstanceOf(HttpException);
        expect(errorCode(err)).toBe("VALIDATION_FAILED");
        expect(JSON.stringify((err as HttpException).getResponse())).toContain(
          "eligibility.legalEntityIds.0",
        );
      }

      // Empty/absent = everyone eligible (legal); a live entity id
      // resolves cleanly. Strictly-increasing froms — each POST is a
      // legal §3.1 succession of the previous open-ended row.
      const froms = ["2031-01-01", "2031-02-01", "2031-03-01", "2031-04-01"];
      const eligibilities: (
        | {
            legalEntityIds?: string[];
            minTenureDays?: number;
            employmentTypes?: string[];
          }
        | undefined
      )[] = [
        undefined,
        {},
        { minTenureDays: 90, employmentTypes: ["full-time"] },
        { legalEntityIds: [entity.id] },
      ];
      for (const [i, eligibility] of eligibilities.entries()) {
        const created = await run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: `E-${code("P")}`,
              effectiveFrom: froms[i]!,
              ...(eligibility === undefined ? {} : { eligibility }),
            },
            a,
            META,
          ),
        );
        expect(created.item.id).toBeDefined();
      }
    },
  );

  envIt(
    "write-side reference checks — missing type 404s; inactive/archived type → LEAVE_INACTIVE_REFERENCE",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: randomUUID(),
              name: "N",
              effectiveFrom: "2025-01-01",
            },
            a,
            META,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
    },
  );

  envIt(
    "a legal entity named in policy eligibility can't hard-delete — the JSONB value-ref counts at the §10 zero-reference gate, and the NO KEY UPDATE eligibility lock makes both races deterministic",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      const entity = await seedEntity(tenantA);
      await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2030-01-01",
        eligibility: { legalEntityIds: [entity.id] },
      });

      // eligibility->legalEntityIds is a VALUE ref — no RESTRICT FK
      // can see it, so the domain count must block the delete.
      await expectHttpError(
        run(tenantA, () =>
          org.hardDelete("legal-entities", entity.id, sysadmin(tenantA), META),
        ),
        409,
        "ORG_REFERENCED",
      );

      // Race 1 — the delete's reference count must read AFTER the
      // row-lock wait, or a reference that commits DURING the wait is
      // invisible: entityB carries NO committed refs. The owner holds
      // it FOR NO KEY UPDATE — the EXACT lock a real policy write
      // holds, not a stronger stand-in: a delete-side read weaker
      // than FOR UPDATE (KEY SHARE, plain) slips under it, counts a
      // stale zero, and the DELETE still waits — but the row is gone
      // instead of ORG_REFERENCED, so the outcome asserts catch it.
      // The correct FOR UPDATE find blocks on the NKU hold; the
      // pg_locks CHECKPOINT proves the delete is waiting on the
      // owner's tx — the only thing the owner holds is this row —
      // and only then does the owner insert the policy and commit:
      // the resumed count must read it → ORG_REFERENCED.
      const entityB = await seedEntity(tenantA);
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR NO KEY UPDATE",
          [entityB.id],
        );
        const pending = run(tenantA, () =>
          org.hardDelete("legal-entities", entityB.id, sysadmin(tenantA), META),
        );
        await waitForLockWaiter();
        await owner!.query(
          `INSERT INTO business.leave_policies
             (tenant_id, leave_type_id, name, effective_from, eligibility)
           VALUES ($1, $2, 'Uncommitted ref', '2031-01-01', $3::jsonb)`,
          [tenantA, t.id, JSON.stringify({ legalEntityIds: [entityB.id] })],
        );
        await owner!.query("COMMIT");
        await expectHttpError(pending, 409, "ORG_REFERENCED");
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }

      // Race 2 — a policy write QUEUED behind an in-flight delete sees
      // the deleted state: the owner holds the entity FOR UPDATE (the
      // lifecycle lock); the checkpoint proves the POST's
      // FOR NO KEY UPDATE eligibility read waits on the owner's tx —
      // the only thing the owner holds is this row; the delete
      // commits; EvalPlanQual re-evaluation means the resumed read
      // finds no row → the write rejects, never inserts a dangling
      // value-ref.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR UPDATE",
          [entity.id],
        );
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "Queued behind delete",
              effectiveFrom: "2040-01-01",
              eligibility: { legalEntityIds: [entity.id] },
            },
            a,
            META,
          ),
        );
        await waitForLockWaiter();
        await owner!.query(
          "DELETE FROM business.legal_entities WHERE id = $1",
          [entity.id],
        );
        await owner!.query("COMMIT");
        await expectHttpError(pending, 422, "VALIDATION_FAILED");
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }
    },
  );

  envIt(
    "the eligibility lock is NO KEY UPDATE — it coexists with a reparent's implicit FOR KEY SHARE (the FOR UPDATE ancestor deadlocked)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const a = actor(tenantA);
      const t = await seedType(tenantA);
      // Sorted per-id locking takes the LOWER uuid first — assign the
      // reparent roles by sort position, not insertion order: parentE
      // is the new parent (locked first), childE the moved child
      // (locked second). Reaching the child wait then PROVES the
      // parent lock is already held — the old scan-order caveat is
      // gone.
      const eA = await seedEntity(tenantA);
      const eB = await seedEntity(tenantA);
      const sorted = [eA, eB].sort((x, y) => x.id.localeCompare(y.id));
      const parentE = sorted[0]!;
      const childE = sorted[1]!;
      await seedPolicy(tenantA, t.id, { effectiveFrom: "2025-01-01" });

      // The reparent's parent lock is an IMPLICIT `FOR KEY SHARE` —
      // Postgres takes it on the new parent validating the self-FK.
      // Held owner-side, it must coexist with the eligibility read:
      // FOR NO KEY UPDATE proceeds; FOR UPDATE queues here — the one
      // observable that separates the lock levels.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR KEY SHARE",
          [parentE.id],
        );
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "Under key share",
              effectiveFrom: "2030-01-01",
              eligibility: { legalEntityIds: [parentE.id] },
            },
            a,
            META,
          ),
        );
        let settled = false;
        void Promise.resolve(pending).then(
          () => {
            settled = true;
          },
          () => {
            settled = true;
          },
        );
        await new Promise((r) => setTimeout(r, 1500));
        expect(
          settled,
          "NO KEY UPDATE coexists with the reparent's implicit FOR KEY SHARE — FOR UPDATE would queue on it",
        ).toBe(true);
        expect((await pending).item.id).toBeDefined();
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }

      // The full reparent shape — {child: FOR UPDATE} + {new parent:
      // FOR KEY SHARE} held together, exactly the reparent's lock set
      // mid-write. The ids arrive UNSORTED (child first) — the impl's
      // own sort must still take the parent first. The pg_locks
      // checkpoint (a session waiting on the owner's xid, whose only
      // held row is childE) proves the write is stopped on the
      // child. That statement must return: under a FOR UPDATE
      // eligibility lock it waits on the write's held parent lock
      // while the write waits on the owner-held child — the deadlock
      // cycle the r2 fix eliminated — and the lock_timeout aborts it
      // as the regression signal.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query("SET LOCAL lock_timeout = '4000'");
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR UPDATE",
          [childE.id],
        );
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "Under reparent",
              effectiveFrom: "2040-01-01",
              eligibility: { legalEntityIds: [childE.id, parentE.id] },
            },
            a,
            META,
          ),
        );
        await waitForLockWaiter();
        // The FK check's own lock — must not conflict with the
        // write's held NO KEY UPDATE on the parent. (Its return alone
        // can't prove the parent was held — phase 3's conflicting
        // write does.)
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR KEY SHARE",
          [parentE.id],
        );
        await owner!.query("COMMIT");
        expect((await pending).item.id).toBeDefined();
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }

      // Phase 3 — the SORT itself, proven by a conflicting write.
      // Same unsorted input, same held child: if the impl sorts, the
      // policy holds parentE (NO KEY UPDATE) while it waits — the
      // owner's non-key-column UPDATE on parentE then conflicts and
      // the pair closes the wait cycle: deadlock → the cycle-closer
      // (the owner's write) aborts. An unsorted impl locks the child
      // first, never holds the parent, and this write sails through —
      // sort-removal is caught, not assumed.
      await owner!.query("BEGIN");
      try {
        await owner!.query(
          "SELECT set_config('app.current_tenant_id', $1, true)",
          [tenantA],
        );
        await owner!.query("SET LOCAL lock_timeout = '4000'");
        await owner!.query(
          "SELECT id FROM business.legal_entities WHERE id = $1 FOR UPDATE",
          [childE.id],
        );
        const pending = run(tenantA, () =>
          leave.createPolicy(
            {
              leaveTypeId: t.id,
              name: "Order proof",
              effectiveFrom: "2050-01-01",
              eligibility: { legalEntityIds: [childE.id, parentE.id] },
            },
            a,
            META,
          ),
        );
        await waitForLockWaiter();
        let policyOutcome: "pending" | "ok" | "err" = "pending";
        let policyErr: unknown;
        void Promise.resolve(pending).then(
          () => {
            policyOutcome = "ok";
          },
          (e: unknown) => {
            policyOutcome = "err";
            policyErr = e;
          },
        );
        const writeResult = await owner!
          .query(
            "UPDATE business.legal_entities SET name = name WHERE id = $1",
            [parentE.id],
          )
          .then(() => "committed")
          .catch((e: Error) => `aborted: ${e.message}`);
        if (writeResult === "committed") {
          // PG picked the POLICY as the deadlock victim — the cycle's
          // existence is still the proof (it only forms because the
          // parent is held); pending is already dead.
          await new Promise((r) => setTimeout(r, 300));
          expect(
            policyOutcome,
            "one side must deadlock — the parent is held (an unsorted impl leaves it free and neither side errors)",
          ).toBe("err");
          const cause = (policyErr as { cause?: { code?: string } } | null)
            ?.cause;
          expect(
            cause?.code ?? String((policyErr as Error)?.message ?? policyErr),
            "the policy must die on the deadlock itself (40P01)",
          ).toMatch(/40P01|deadlock/i);
        } else {
          // The write was the cycle-closer: it aborts BECAUSE the
          // policy holds the parent — an unsorted impl leaves the
          // parent free and this write commits instead. Releasing
          // the child then lets the policy complete.
          expect(
            writeResult,
            "the parent's held lock must deadlock the conflicting write",
          ).toMatch(/deadlock|lock timeout/i);
          await owner!.query("ROLLBACK");
          expect((await pending).item.id).toBeDefined();
        }
      } finally {
        await owner!.query("ROLLBACK").catch(() => {});
      }
    },
  );
});

// ────────────────────────────────────────────────────────────────────

describe("deny matrix — real guard + real LeaveController metadata (07 §2, 13 §5)", () => {
  envIt(
    "unauthenticated → 401; manager/self (no leave keys) → 403 on every verb; leave:read reads not writes; leave:write writes",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { user, accessToken } = await seedUserAndToken(tenantA);
      const authed = {
        headers: { authorization: `Bearer ${accessToken}` },
      };

      // Real handlers — the guard reads their @RequiresPermissions
      // metadata, so this asserts BOTH the wiring and the enforcement.
      const proto = LeaveController.prototype as unknown as Record<
        string,
        (...args: never[]) => unknown
      >;
      const readHandler = proto["listTypes"];
      const writeHandler = proto["createType"];
      const policyRead = proto["listPolicies"];
      const policyWrite = proto["createPolicy"];
      const archiveHandler = proto["archiveType"];
      const restoreHandler = proto["restoreType"];
      const purgeHandler = proto["purgeType"];
      const patchTypeHandler = proto["updateType"];
      const patchPolicyHandler = proto["patchPolicy"];
      const everyVerb = [
        readHandler,
        writeHandler,
        policyRead,
        policyWrite,
        archiveHandler,
        restoreHandler,
        purgeHandler,
        patchTypeHandler,
        patchPolicyHandler,
      ];

      // No token → UNAUTHENTICATED.
      await expectHttpError(
        run(tenantA, () =>
          guard.canActivate(guardCtx({ headers: {} }, readHandler)),
        ),
        401,
        "UNAUTHENTICATED",
      );

      // SELF — a valid token, zero grants: denied on EVERY verb.
      for (const handler of everyVerb) {
        await expectHttpError(
          run(tenantA, () => guard.canActivate(guardCtx(authed, handler))),
          403,
          "PERMISSION_DENIED",
        );
      }

      // MANAGER — the seeded manager key set ({team:read, org:read},
      // no leave keys): denied on EVERY verb.
      const manager = await seedUserAndToken(tenantA);
      await grantPermission(tenantA, manager.user.id, "team:read");
      await grantPermission(tenantA, manager.user.id, "org:read");
      const managerReq = {
        headers: { authorization: `Bearer ${manager.accessToken}` },
      };
      for (const handler of everyVerb) {
        await expectHttpError(
          run(tenantA, () => guard.canActivate(guardCtx(managerReq, handler))),
          403,
          "PERMISSION_DENIED",
        );
      }

      // leave:read — reads pass, writes still deny.
      await grantPermission(tenantA, user.id, "leave:read");
      const req2 = {
        headers: { authorization: `Bearer ${accessToken}` },
      };
      for (const handler of [readHandler, policyRead]) {
        expect(
          await run(tenantA, () => guard.canActivate(guardCtx(req2, handler))),
        ).toBe(true);
      }
      for (const handler of [writeHandler, policyWrite, archiveHandler]) {
        await expectHttpError(
          run(tenantA, () => guard.canActivate(guardCtx(req2, handler))),
          403,
          "PERMISSION_DENIED",
        );
      }

      // leave:write — the write verbs open; lifecycle verbs still gate
      // on their own keys.
      await grantPermission(tenantA, user.id, "leave:write");
      const req3 = {
        headers: { authorization: `Bearer ${accessToken}` },
      };
      for (const handler of [writeHandler, policyWrite, patchTypeHandler]) {
        expect(
          await run(tenantA, () => guard.canActivate(guardCtx(req3, handler))),
        ).toBe(true);
      }
      for (const handler of [archiveHandler, restoreHandler, purgeHandler]) {
        await expectHttpError(
          run(tenantA, () => guard.canActivate(guardCtx(req3, handler))),
          403,
          "PERMISSION_DENIED",
        );
      }
      for (const [handler, key] of [
        [archiveHandler, "leave:archive"],
        [restoreHandler, "leave:restore"],
        [purgeHandler, "leave:purge"],
      ] as const) {
        await grantPermission(tenantA, user.id, key);
        const req4 = {
          headers: { authorization: `Bearer ${accessToken}` },
        };
        expect(
          await run(tenantA, () => guard.canActivate(guardCtx(req4, handler))),
        ).toBe(true);
      }
    },
  );

  envIt(
    "every leave route carries a leave:* key — a missing decorator would silently fail open to authn-only",
    { timeout: TEST_TIMEOUT },
    async () => {
      const proto = LeaveController.prototype as unknown as Record<
        string,
        (...args: never[]) => unknown
      >;
      const expectations: Record<string, string[]> = {
        listTypes: ["leave:read"],
        getType: ["leave:read"],
        createType: ["leave:write"],
        updateType: ["leave:write"],
        archiveType: ["leave:archive"],
        restoreType: ["leave:restore"],
        purgeType: ["leave:purge"],
        listPolicies: ["leave:read"],
        getPolicy: ["leave:read"],
        createPolicy: ["leave:write"],
        patchPolicy: ["leave:write"],
      };
      for (const [method, expected] of Object.entries(expectations)) {
        const handler = proto[method];
        expect(handler, `${method} not on LeaveController`).toBeDefined();
        const meta = Reflect.getMetadata(
          REQUIRED_PERMISSIONS_KEY,
          handler as object,
        ) as string[] | undefined;
        expect(meta, `${method} missing @RequiresPermissions`).toEqual(
          expected,
        );
      }
      // §10's non-permission gates deliberately carry NO decorator:
      // hardDelete's OR-gate (creator | leave:hard-delete | sysadmin)
      // and unpurge's role gate are service-evaluated.
      for (const method of ["hardDeleteType", "unpurgeType"]) {
        const handler = proto[method];
        expect(handler, `${method} not on LeaveController`).toBeDefined();
        expect(
          Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler as object),
          `${method} must stay undecorated — §10's gate is not a key`,
        ).toBeUndefined();
      }
    },
  );
});

describe("cross-tenant — RLS invisibility, never a leak (00 §3)", () => {
  envIt(
    "tenant A's types and policies are invisible to tenant B: reads 404, lists exclude, writes to A's ids 404",
    { timeout: TEST_TIMEOUT },
    async () => {
      const b = actor(tenantB);
      const t = await seedType(tenantA);
      const p = await seedPolicy(tenantA, t.id, {
        effectiveFrom: "2025-01-01",
      });

      await expectHttpError(
        run(tenantB, () => leave.getType(t.id)),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantB, () => leave.getPolicy(p.id)),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );

      const types = await run(tenantB, () => leave.listTypes({}, b));
      expect(types.items.some((x) => x.id === t.id)).toBe(false);
      const policies = await run(tenantB, () => leave.listPolicies({}, b));
      expect(policies.items.some((x) => x.id === p.id)).toBe(false);

      // Writes through A's ids are just as invisible.
      await expectHttpError(
        run(tenantB, () => leave.archiveType(t.id, b, META)),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantB, () =>
          leave.createPolicy(
            { leaveTypeId: t.id, name: "N", effectiveFrom: "2030-01-01" },
            b,
            META,
          ),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
      await expectHttpError(
        run(tenantB, () =>
          leave.patchPolicy(p.id, { effectiveTo: "2026-01-01" }, b, META),
        ),
        404,
        LEAVE_ERROR_CODES.NOT_FOUND,
      );
    },
  );
});
