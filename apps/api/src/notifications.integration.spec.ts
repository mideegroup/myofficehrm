import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import { connectErasure, findOutboxEventById } from "@myofficehrm/db-business";
import type { DocumentType } from "@myofficehrm/db-business";

import { LeaveService } from "./hrm/leave/leave.service.js";
import { RowsetService } from "./hrm/employee/rowset.service.js";
import { JobConsumersService } from "./hrm/jobs/job-consumers.service.js";
import { NotificationsService } from "./hrm/notifications/notifications.service.js";
import { OrgService } from "./hrm/org/org.service.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { DocumentRepository } from "./shared/documents/document.repository.js";
import { EmployeeRepository } from "./shared/employee/employee.repository.js";
import { LeaveRepository } from "./shared/leave/leave.repository.js";
import { NotificationRepository } from "./shared/notifications/notification.repository.js";
import { JobRunnerService } from "./shared/jobs/job-runner.service.js";
import { specTenantDirectory } from "./shared/jobs/spec-tenant-directory.js";
import { OrgRepository } from "./shared/org/org.repository.js";
import { OutboxService } from "./shared/outbox/outbox.service.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import { WorkflowRepository } from "./shared/workflows/workflow.repository.js";
import { deleteTenantFixtureRows } from "./shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";

/**
 * P3-T8 derivation acceptance suite (leave.md §12.2 + `03` §8) — the
 * in-app notification consumers on the REAL outbox machinery: every
 * event fires through the domain seams (`LeaveService` create/decide/
 * cancel — never a fabricated row; `document.expiring` rides the same
 * `outbox.append` the sweep's emitter writes) and dispatches through
 * the post-commit `drainPending`. The card's acceptance lines:
 *
 *  • a leave submit delivers the assignee's user + each covering
 *    delegate's user an `inapp` `leave.requested`; a parked mint
 *    (NULL assignee) delivers NONE (the recorded ruling).
 *  • decide (`leave.approved`/`leave.rejected`) notifies the
 *    requester's user — the subject employee's linked user, not the
 *    filer's `createdBy` (the admin-filed case is asserted).
 *  • `leave.cancelled` splits on `cancelledBy` + the emit's trusted
 *    `system` flag (a user-typed 'separation' reason can't
 *    counterfeit it): self → the task's assignee whatever its state
 *    (pending→cancelled withdrew queue work; approved reversed a
 *    decision — §12.2's "decided work undone"); admin/system → the
 *    requester.
 *  • `document.expiring` notifies the owning employee's user — the
 *    REAL sweep emits it (`tickTenant` + `markDue`, never an
 *    appended fixture); unlinked owners SKIP; `sensitive` documents
 *    mint nothing (§8.2's group gate outranks §12.2 — suppression
 *    at derivation).
 *  • `(user, category, 'inapp', enabled=false)` suppresses the row at
 *    derivation — the notification never exists to read; suppression
 *    is category-scoped (an unrelated disabled cell doesn't leak).
 *  • employees with no linked user are SKIPs, never failures.
 *  • re-delivering the SAME event mints nothing new — the
 *    `payload.outboxEventId` checked insert is the no-double posture.
 *
 * DB-gated like the bff spec (BUSINESS + CATALOG) plus
 * MIGRATION_DATABASE_URL — the `document.expiring` case drives the
 * REAL sweep (`tickTenant` + a `markDue` owner write, the sweeps
 * spec's own posture), never an appended fixture row. KMS
 * self-provides the scratch KEK. Lives at src root with the leave
 * spec's precedent.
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

const directoryModule = specTenantDirectory([
  {
    id: tenantA as TenantId,
    slug: "spec-notifs-a",
    name: "Spec Notifs A",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
let leave: LeaveService;
let rowset: RowsetService;
let notifications: NotificationsService;
let org: OrgService;
let leaveRepo: LeaveRepository;
let orgRepo: OrgRepository;
let employeeRepo: EmployeeRepository;
let docRepo: DocumentRepository;
let notificationRepo: NotificationRepository;
let outbox: OutboxService;
let workflowRepo: WorkflowRepository;
let authRepo: AuthRepository;
let runner: JobRunnerService;
let owner: Awaited<ReturnType<typeof connectErasure>> | undefined;

const seededUserIds: { tenantId: string; userId: string }[] = [];

/** Same lazy-import posture as the leave spec — SharedModule's
 *  `validateEnv` must not fire on env-free runs. */
async function boot(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { HrmModule }] = await Promise.all([
    import("./shared/shared.module.js"),
    import("./hrm/hrm.module.js"),
  ]);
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
    // The runner + the `document.expiring` consumer — the sweeps
    // spec's composition; `tickTenant` drives the real emitter.
    providers: [JobRunnerService, JobConsumersService],
  })
  class TestModule {}
  const ctx = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
  });
  await ctx.init();
  return ctx;
}

function run<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
  return context.run({ tenantId: tenantId as TenantId, source: "job" }, fn);
}

/** Owner-tier mutation inside the tenant's RLS window — fixture
 *  surgery (`run_at` due-marking) that `app_runtime`'s grants
 *  deliberately can't reach (the sweeps spec's own helper). */
async function withOwner<T>(fn: () => Promise<T>): Promise<T> {
  await owner!.query("BEGIN");
  await owner!.query(
    "SELECT set_config('app.current_tenant_id', $1::text, true)",
    [tenantA],
  );
  try {
    const out = await fn();
    await owner!.query("COMMIT");
    return out;
  } catch (e) {
    await owner!.query("ROLLBACK").catch(() => {});
    throw e;
  }
}

const markDue = (type: string) =>
  withOwner(() =>
    owner!.query(
      `UPDATE business.scheduled_jobs SET run_at = now() WHERE type = $1`,
      [type],
    ),
  );

const META = {
  ip: "203.0.113.42",
  userAgent: "notifications-spec/1.0",
  requestId: randomUUID(),
} as const;

function actor(
  tenantId: string,
  extra: {
    permissions?: string[];
    userId?: string;
    grants?: ScopedGrant[];
  } = {},
): AuthPrincipal {
  const permissions = new Set(
    extra.permissions ?? ["leave:read", "leave:write", "leave:approve"],
  );
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "notifications-spec@example.invalid",
      displayName: "Notifications Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set<string>(),
    scope: {
      grants: extra.grants ?? [
        {
          roleKey: "spec",
          keys: permissions,
          scopeType: "all",

          scopeDepartmentId: null,
          scopeLocationId: null,
          scopeManagerId: null,
          scopeGroupId: null,
        },
      ],
    },
  };
}

const code = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();
const day = (offsetDays: number): string =>
  new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
const addDays = (iso: string, n: number): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);
/** A mid-year Monday with in-year runway both ways (the leave spec's
 *  convention) — request fixtures must land on Mon–Fri weekdays or
 *  §5.2's chargeable count is zero. */
const midYearMonday = (): string => {
  const jun15 = `${day(0).slice(0, 4)}-06-15`;
  const dow = new Date(`${jun15}T00:00:00Z`).getUTCDay();
  return addDays(jun15, (8 - dow) % 7 || 7);
};
/** The first Mon–Fri inside the leave-year that is NOT already booked,
 *  preferring a two-day future margin — the cancel-after-approve fixture
 *  needs `endDate >= today` in the employee's business zone
 *  (`cancelRequestLeg`'s 'approved past endDate' guard), not merely in
 *  UTC. UTC+14 zones already read tomorrow while the UTC fixture clock
 *  reads today, and the two-day margin also survives a test crossing
 *  midnight. Late-December runs fall back through narrower margins rather
 *  than leaving the seeded leave year; only a year-end with no bookable
 *  weekday remains the documented residual (the next leave-year's
 *  entitlement isn't seeded). */
const upcomingInYearWeekday = (
  exclude: ReadonlySet<string> = new Set(),
): string => {
  const today = day(0);
  const dec31 = `${today.slice(0, 4)}-12-31`;
  for (const offset of [2, 1, 0]) {
    for (let d = day(offset); d <= dec31; d = addDays(d, 1)) {
      const dow = new Date(`${d}T00:00:00Z`).getUTCDay();
      if (dow >= 1 && dow <= 5 && !exclude.has(d)) return d;
    }
  }
  return today;
};
const currentPeriod = () => `${day(0).slice(0, 4)}-01-01`;

async function seedUser(tenantId: string) {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  return user;
}

async function seedEntity(tenantId: string) {
  const created = await run(tenantId, () =>
    org.createLegalEntity(
      {
        name: `Entity ${code("E")}`,
        code: code("ENT"),
        country: "LK",
        currencyCode: "LKR",
        timezone: "Asia/Colombo",
      },
      actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function seedSchedule(tenantId: string) {
  return run(tenantId, () =>
    orgRepo.withTx((tx) =>
      orgRepo.insertWorkSchedule(tx, {
        name: `Spec-${code("S")}`,
        timezone: "Asia/Colombo",
        weeklyPattern: { "1": 8, "2": 8, "3": 8, "4": 8, "5": 8 },
        hoursPerWeek: "40.00",
      }),
    ),
  );
}

async function seedEmployee(
  tenantId: string,
  extra: { userId?: string; legalEntityId?: string; workScheduleId?: string },
) {
  const a = actor(tenantId);
  return run(tenantId, () =>
    employeeRepo.withTx((tx) =>
      employeeRepo.insertEmployee(tx, {
        firstName: "Spec",
        lastName: `Emp-${code("E")}`,
        status: "active",
        ...(extra.userId === undefined ? {} : { userId: extra.userId }),
        ...(extra.legalEntityId === undefined
          ? {}
          : { legalEntityId: extra.legalEntityId }),
        ...(extra.workScheduleId === undefined
          ? {}
          : { workScheduleId: extra.workScheduleId }),
        createdBy: a.userId,
      }),
    ),
  );
}

/** §7.3's assignee resolution reads the ACTIVE employment's
 *  `managerId` — the employee row's own column is a different axis. */
async function seedEmployment(
  tenantId: string,
  employeeId: string,
  legalEntityId: string,
  managerId?: string,
) {
  return run(tenantId, () =>
    employeeRepo.withTx((tx) =>
      employeeRepo.insertEmployment(tx, {
        employeeId,
        legalEntityId,
        employeeNumber: `E${code("N")}`,
        status: "active",
        startDate: `${day(0).slice(0, 4)}-01-02`,
        ...(managerId === undefined ? {} : { managerId }),
      }),
    ),
  );
}

async function seedType(tenantId: string) {
  const created = await run(tenantId, () =>
    leave.createType(
      { code: code("LT"), name: `Type ${code("T")}` },
      actor(tenantId),
      META,
    ),
  );
  return created.item;
}

async function postEntitlement(
  tenantId: string,
  employeeId: string,
  leaveTypeId: string,
) {
  return run(tenantId, () =>
    leave.postEntitlement(
      { employeeId, leaveTypeId, period: currentPeriod(), amount: 10 },
      actor(tenantId),
      META,
    ),
  );
}

/** The submitted-request composite — a requester employee (optionally
 *  user-linked) under an employment whose `managerId` resolves the
 *  §7.3 assignee (undefined → the parked pool). */
async function seedLeaveSubject(
  tenantId: string,
  opts: {
    requesterUserId?: string | undefined;
    managerEmployeeId?: string | undefined;
  } = {},
) {
  const entity = await seedEntity(tenantId);
  const schedule = await seedSchedule(tenantId);
  const emp = await seedEmployee(tenantId, {
    legalEntityId: entity.id,
    workScheduleId: schedule.id,
    ...(opts.requesterUserId === undefined
      ? {}
      : { userId: opts.requesterUserId }),
  });
  await seedEmployment(tenantId, emp.id, entity.id, opts.managerEmployeeId);
  const type = await seedType(tenantId);
  await postEntitlement(tenantId, emp.id, type.id);
  return { entity, emp, type };
}

async function submitRequest(
  tenantId: string,
  opts: { employeeId: string; leaveTypeId: string; startDate?: string },
) {
  const start = opts.startDate ?? midYearMonday();
  const created = await run(tenantId, () =>
    leave.createRequest(
      {
        employeeId: opts.employeeId,
        leaveTypeId: opts.leaveTypeId,
        startDate: start,
        endDate: start,
        reason: "spec request",
        submit: true,
      },
      actor(tenantId),
      META,
    ),
  );
  return created.item;
}

/** The task minted for the request's instance — the decide/cancel
 *  fixtures' task-id resolution. */
async function taskOf(tenantId: string, workflowInstanceId: string) {
  return run(tenantId, () =>
    workflowRepo.withTx(async (tx) => {
      const tasks = await workflowRepo.listWorkflowTasksByInstance(
        tx,
        workflowInstanceId,
      );
      return tasks[0];
    }),
  );
}

/** The spec's assertion read — a user's notification page verbatim. */
async function feed(tenantId: string, userId: string) {
  return run(tenantId, () =>
    notificationRepo.withTx((tx) =>
      notificationRepo.listNotificationsPage(tx, { userId, limit: 200 }),
    ),
  );
}

async function suppress(tenantId: string, userId: string, category: string) {
  return run(tenantId, () =>
    notificationRepo.withTx((tx) =>
      notificationRepo.insertNotificationPreference(tx, {
        userId,
        category,
        channel: "inapp",
        enabled: false,
      }),
    ),
  );
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  // The spec drives `tickTenant` manually; leaving the interval runner
  // enabled lets a background tick race the due-marked document sweep.
  process.env.JOBS_RUNNER_ENABLED = "false";
  // The document-expiring fixtures assume the default lead windows
  // — pin the knob (set, not ??=) so an ambient override can't
  // shrink the sweep's selection out from under the emitted-event
  // assertions.
  process.env.JOBS_DOC_EXPIRING_LEAD_DAYS = "30,14,7";
  app = await boot();
  context = app.get(TenantContext);
  leave = app.get(LeaveService);
  rowset = app.get(RowsetService);
  notifications = app.get(NotificationsService);
  org = app.get(OrgService);
  leaveRepo = app.get(LeaveRepository);
  orgRepo = app.get(OrgRepository);
  employeeRepo = app.get(EmployeeRepository);
  docRepo = app.get(DocumentRepository);
  notificationRepo = app.get(NotificationRepository);
  outbox = app.get(OutboxService);
  workflowRepo = app.get(WorkflowRepository);
  authRepo = app.get(AuthRepository);
  runner = app.get(JobRunnerService);
  owner = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
  await run(tenantA, () => seedActorPrincipalFixtures(authRepo));
  await run(tenantA, () =>
    workflowRepo.withTx((tx) => workflowRepo.ensureBuiltInWorkflowGraph(tx)),
  );
}, TEST_TIMEOUT);

afterAll(async () => {
  if (!DB) return;
  try {
    await run(tenantA, async () => {
      await employeeRepo.withTx((tx) => employeeRepo.purgeEmployeeData(tx));
      await deleteTenantFixtureRows([tenantA]);
      await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
      await authRepo.deleteAllEvents();
    });
  } finally {
    await owner?.end().catch(() => {});
    await app?.close();
  }
});

describe("P3-T8 notification derivation (leave.md §12.2)", () => {
  envIt(
    "leave.requested delivers the assignee's user + each covering delegate's user; parked mints nothing",
    { timeout: TEST_TIMEOUT },
    async () => {
      const mgrUser = await seedUser(tenantA);
      const mgrEmp = await seedEmployee(tenantA, { userId: mgrUser.id });
      const dlgUser = await seedUser(tenantA);
      const dlgEmp = await seedEmployee(tenantA, { userId: dlgUser.id });
      const lapsedUser = await seedUser(tenantA);
      const lapsedEmp = await seedEmployee(tenantA, { userId: lapsedUser.id });
      const reqUser = await seedUser(tenantA);
      const { emp, type } = await seedLeaveSubject(tenantA, {
        requesterUserId: reqUser.id,
        managerEmployeeId: mgrEmp.id,
      });

      // Coverage evaluated at consume time: an in-window delegate
      // gets the row; a lapsed one doesn't (the historical window
      // never retroactively notifies).
      await run(tenantA, () =>
        rowset.createDelegation(
          mgrEmp.id,
          {
            delegateId: dlgEmp.id,
            scope: "leaveApprovals",
            fromDate: day(0),
            toDate: day(30),
          },
          actor(tenantA, { userId: mgrUser.id, permissions: [], grants: [] }),
          META,
        ),
      );
      await run(tenantA, () =>
        rowset.createDelegation(
          mgrEmp.id,
          {
            delegateId: lapsedEmp.id,
            scope: "leaveApprovals",
            fromDate: "2020-01-01",
            toDate: "2020-06-30",
          },
          actor(tenantA, { userId: mgrUser.id, permissions: [], grants: [] }),
          META,
        ),
      );

      const req = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
      });

      const [mgrFeed, dlgFeed, lapsedFeed, reqFeed] = await Promise.all([
        feed(tenantA, mgrUser.id),
        feed(tenantA, dlgUser.id),
        feed(tenantA, lapsedUser.id),
        feed(tenantA, reqUser.id),
      ]);
      for (const [label, page] of [
        ["assignee", mgrFeed],
        ["delegate", dlgFeed],
      ] as const) {
        const hit = page.find((n) => n.type === "leave.requested");
        expect(hit, `${label} notified`).toBeDefined();
        expect(hit!.channel).toBe("inapp");
        expect(hit!.readAt).toBeNull();
        const payload = hit!.payload as Record<string, unknown>;
        expect(payload["title"]).toBe("Leave request awaiting approval");
        expect(payload["body"]).toContain(`requested ${type.name}`);
        expect(payload["requestId"]).toBe(req.id);
        expect(payload["employeeId"]).toBe(emp.id);
        expect(payload["outboxEventId"]).toBeDefined();
      }
      expect(
        lapsedFeed.filter((n) => n.type === "leave.requested"),
        "lapsed delegate notified nobody",
      ).toHaveLength(0);
      // The requester is not a recipient of their own request event.
      expect(reqFeed.filter((n) => n.type === "leave.requested")).toHaveLength(
        0,
      );

      // ── Re-delivery — the same event row re-invoked writes nothing
      // new (the payload.outboxEventId checked insert IS the dedupe).
      const events = await run(tenantA, () =>
        leaveRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.requested" }),
        ),
      );
      const event = events.find(
        (e) => (e.payload as Record<string, unknown>)["requestId"] === req.id,
      );
      expect(event).toBeDefined();
      await run(tenantA, () =>
        notificationRepo.withTx((tx) =>
          notifications.deriveFromEvent(tx, event!),
        ),
      );
      const mgrAfter = await feed(tenantA, mgrUser.id);
      expect(
        mgrAfter.filter((n) => n.type === "leave.requested"),
        "re-delivery mints no second row",
      ).toHaveLength(1);
      const dlgAfter = await feed(tenantA, dlgUser.id);
      expect(dlgAfter.filter((n) => n.type === "leave.requested")).toHaveLength(
        1,
      );

      // ── Parked mint — an employment without a manager parks the
      // task (NULL assignee): NO notification rows anywhere (the
      // recorded ruling — the leave:approve bound sees the work in
      // /approvals, no per-user fan-out is guessed).
      const parkedReqUser = await seedUser(tenantA);
      const parked = await seedLeaveSubject(tenantA, {
        requesterUserId: parkedReqUser.id,
      });
      await submitRequest(tenantA, {
        employeeId: parked.emp.id,
        leaveTypeId: parked.type.id,
      });
      const parkedFeed = await feed(tenantA, parkedReqUser.id);
      expect(
        parkedFeed.filter((n) => n.type === "leave.requested"),
      ).toHaveLength(0);
      const mgrParked = await feed(tenantA, mgrUser.id);
      expect(
        mgrParked.filter(
          (n) =>
            n.type === "leave.requested" &&
            (n.payload as Record<string, unknown>)["employeeId"] ===
              parked.emp.id,
        ),
        "parked mint fanned out",
      ).toHaveLength(0);
    },
  );

  envIt(
    "decide notifies the requester's user (subject — not the admin filer); self/admin cancel split per §12.2",
    { timeout: TEST_TIMEOUT },
    async () => {
      const mgrUser = await seedUser(tenantA);
      const mgrEmp = await seedEmployee(tenantA, { userId: mgrUser.id });
      const reqUser = await seedUser(tenantA);
      const { emp, type } = await seedLeaveSubject(tenantA, {
        requesterUserId: reqUser.id,
        managerEmployeeId: mgrEmp.id,
      });
      const requester = actor(tenantA, {
        userId: reqUser.id,
        permissions: [],
        grants: [],
      });
      const mgr = actor(tenantA, {
        userId: mgrUser.id,
        permissions: [],
        grants: [],
      });

      // approve → requester; reject → requester. The assignee hears
      // nothing on decide (§12.2's table verbatim).
      const mon = midYearMonday();
      for (const [idx, decision] of [
        [0, "approved"],
        [1, "rejected"],
      ] as const) {
        const req = await submitRequest(tenantA, {
          employeeId: emp.id,
          leaveTypeId: type.id,
          startDate: addDays(mon, idx),
        });
        const task = await taskOf(tenantA, req.workflowInstanceId!);
        await run(tenantA, () =>
          leave.decideApproval(
            task!.id,
            { decision, ...(decision === "rejected" ? { comment: "no" } : {}) },
            mgr,
            META,
          ),
        );
        const mine = (await feed(tenantA, reqUser.id)).filter(
          (n) =>
            n.type === `leave.${decision}` &&
            (n.payload as Record<string, unknown>)["requestId"] === req.id,
        );
        expect(mine, `requester notified on ${decision}`).toHaveLength(1);
        const payload = mine[0]!.payload as Record<string, unknown>;
        expect(payload["title"]).toBe(`Leave request ${decision}`);
        const theirs = (await feed(tenantA, mgrUser.id)).filter(
          (n) =>
            (n.type === "leave.approved" || n.type === "leave.rejected") &&
            (n.payload as Record<string, unknown>)["requestId"] === req.id,
        );
        expect(theirs, "assignee notified on decide").toHaveLength(0);
      }

      // Self-cancel a still-pending request → the ASSIGNNEE's user is
      // notified (the pending task's work is undone).
      const pending = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: addDays(mon, 7),
      });
      await run(tenantA, () =>
        leave.cancelOwnRequest(
          pending.id,
          { reason: "changed" },
          requester,
          META,
        ),
      );
      const mgrCancelled = (await feed(tenantA, mgrUser.id)).filter(
        (n) =>
          n.type === "leave.cancelled" &&
          (n.payload as Record<string, unknown>)["requestId"] === pending.id,
      );
      expect(mgrCancelled, "self-cancel notifies assignee").toHaveLength(1);
      const selfFeed = (await feed(tenantA, reqUser.id)).filter(
        (n) =>
          n.type === "leave.cancelled" &&
          (n.payload as Record<string, unknown>)["requestId"] === pending.id,
      );
      expect(selfFeed, "self-cancel notifies requester").toHaveLength(0);

      // A user-typed reason can never counterfeit the system leg —
      // 'separation' typed free-hand on a SELF cancel still routes
      // self-side (the emit's `system` flag is the discriminator,
      // never the reason string).
      const spoofed = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: addDays(mon, 10),
      });
      await run(tenantA, () =>
        leave.cancelOwnRequest(
          spoofed.id,
          { reason: "separation" },
          requester,
          META,
        ),
      );
      const mgrSpoofed = (await feed(tenantA, mgrUser.id)).filter(
        (n) =>
          n.type === "leave.cancelled" &&
          (n.payload as Record<string, unknown>)["requestId"] === spoofed.id,
      );
      expect(
        mgrSpoofed,
        "typed 'separation' still notifies the assignee (self leg)",
      ).toHaveLength(1);
      const reqSpoofed = (await feed(tenantA, reqUser.id)).filter(
        (n) =>
          n.type === "leave.cancelled" &&
          (n.payload as Record<string, unknown>)["requestId"] === spoofed.id,
      );
      expect(
        reqSpoofed,
        "typed 'separation' never routes admin-side",
      ).toHaveLength(0);

      // Admin-cancel → the REQUESTER's user (a reason is §8.1's own
      // rule for foreign cancels).
      const foreign = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: addDays(mon, 8),
      });
      await run(tenantA, () =>
        leave.cancelRequest(
          foreign.id,
          { reason: "admin cleanup" },
          actor(tenantA),
          META,
        ),
      );
      const reqCancelled = (await feed(tenantA, reqUser.id)).filter(
        (n) =>
          n.type === "leave.cancelled" &&
          (n.payload as Record<string, unknown>)["requestId"] === foreign.id,
      );
      expect(reqCancelled, "admin-cancel notifies requester").toHaveLength(1);
      const mgrForeign = (await feed(tenantA, mgrUser.id)).filter(
        (n) =>
          n.type === "leave.cancelled" &&
          (n.payload as Record<string, unknown>)["requestId"] === foreign.id,
      );
      expect(mgrForeign, "admin-cancel notifies assignee").toHaveLength(0);

      // Self-cancel of an APPROVED request → §12.2's "decided work
      // undone" verbatim: the assignee's user IS notified (their
      // approval was reversed — the approved leave vanished from
      // their staffing picture); the requester hears nothing.
      const booked = new Set([0, 1, 7, 8, 10].map((n) => addDays(mon, n)));
      const decidable = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: upcomingInYearWeekday(booked),
      });
      const dTask = await taskOf(tenantA, decidable.workflowInstanceId!);
      await run(tenantA, () =>
        leave.decideApproval(dTask!.id, { decision: "approved" }, mgr, META),
      );
      await run(tenantA, () =>
        leave.cancelOwnRequest(
          decidable.id,
          { reason: "plans changed" },
          requester,
          META,
        ),
      );
      const mgrDecided = (await feed(tenantA, mgrUser.id)).filter(
        (n) =>
          n.type === "leave.cancelled" &&
          (n.payload as Record<string, unknown>)["requestId"] === decidable.id,
      );
      expect(
        mgrDecided,
        "approved-cancel notifies the assignee — decided work undone",
      ).toHaveLength(1);
      const reqDecided = (await feed(tenantA, reqUser.id)).filter(
        (n) =>
          n.type === "leave.cancelled" &&
          (n.payload as Record<string, unknown>)["requestId"] === decidable.id,
      );
      expect(
        reqDecided,
        "self-cancel never notifies the requester",
      ).toHaveLength(0);
    },
  );

  envIt(
    "P5-T3 rolling window — decision-scoped exactly-once: legacy stranded events still derive, mixed-version drains never double-notify, erasure key present",
    { timeout: TEST_TIMEOUT },
    async () => {
      const mgrUser = await seedUser(tenantA);
      const mgrEmp = await seedEmployee(tenantA, { userId: mgrUser.id });
      const reqUser = await seedUser(tenantA);
      const { emp, type } = await seedLeaveSubject(tenantA, {
        requesterUserId: reqUser.id,
        managerEmployeeId: mgrEmp.id,
      });
      const mgr = actor(tenantA, {
        userId: mgrUser.id,
        permissions: [],
        grants: [],
      });
      const mon = midYearMonday();

      /** The Phase-3-shaped domain event payload — identical pre- and
       *  post-conversion (the emission shape never changed), so a
       *  hand-appended row IS the stranded-legacy-event simulation. */
      const domainPayload = (
        req: { id: string; employeeId: string; leaveTypeId: string },
        taskId: string,
        decision: "approved" | "rejected",
        startDate: string,
      ) => ({
        tenant_id: tenantA,
        requestId: req.id,
        employeeId: req.employeeId,
        leaveTypeId: req.leaveTypeId,
        period: null,
        amount: 1,
        unit: "day",
        startDate,
        endDate: startDate,
        taskId,
        assigneeEmployeeId: mgrEmp.id,
        actorId: mgr.userId,
        decidedBy: mgr.userId,
        ...(decision === "rejected" ? {} : { onLeaveApplied: false }),
      });

      const decisionRows = (
        rows: { type: string; payload: unknown }[],
        requestId: string,
        type: string,
      ) =>
        rows.filter(
          (n) =>
            n.type === type &&
            (n.payload as Record<string, unknown>)["requestId"] === requestId,
        );

      /** The PRIOR runtime's decision drain, verbatim semantics from
       *  the development-branch deriveFromEvent: dedupe is the
       *  per-event lookup ONLY (`payload.outboxEventId` = the drained
       *  event's own id — no task-scoped union, no pairing), then a
       *  plain per-recipient insert keyed under that same id. The
       *  recipient-resolution/suppression chain is version-invariant,
       *  so this dedupe+insert shape IS the honest mixed-version probe
       *  (PR #93 round-2 — the ordering proofs must exercise the prior
       *  runtime's actual paths, not two calls to the new handler). */
      const priorRuntimeDrain = (
        event: { id: string },
        type: string,
        refs: Record<string, unknown>,
      ) =>
        run(tenantA, () =>
          notificationRepo.withTx(async (tx) => {
            const notified =
              await notificationRepo.listNotificationRecipientIdsForEvent(
                tx,
                type,
                event.id,
              );
            if (notified.includes(reqUser.id)) return { wrote: false };
            await notificationRepo.insertNotifications(tx, [
              {
                userId: reqUser.id,
                type,
                channel: "inapp" as const,
                payload: {
                  title: "prior-runtime copy",
                  body: "prior-runtime copy",
                  outboxEventId: event.id,
                  ...refs,
                },
              },
            ]);
            return { wrote: true };
          }),
        );

      // ── Leg 1: the stranded legacy event — a bare leave.approved
      // row (NO workflow twin anywhere) still derives the requester
      // notification in the new binary. This is the pre-cutover
      // decision whose event outlived the last N−1 worker.
      const legacyReq = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: mon,
      });
      const legacyTask = await taskOf(tenantA, legacyReq.workflowInstanceId!);
      await run(tenantA, () =>
        notificationRepo.withTx(async (tx) => {
          await outbox.append(tx, tenantA, {
            type: "leave.approved",
            payload: domainPayload(legacyReq, legacyTask!.id, "approved", mon),
          });
        }),
      );
      const legacyEvents = await run(tenantA, () =>
        notificationRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "leave.approved" }),
        ),
      );
      const legacyEvent = legacyEvents.find(
        (e) =>
          (e.payload as Record<string, unknown>)["requestId"] === legacyReq.id,
      )!;
      expect(legacyEvent).toBeDefined();
      await run(tenantA, () =>
        notificationRepo.withTx((tx) =>
          notifications.deriveFromEvent(tx, legacyEvent),
        ),
      );
      let mine = decisionRows(
        await feed(tenantA, reqUser.id),
        legacyReq.id,
        "leave.approved",
      );
      expect(mine, "stranded legacy event derives the requester").toHaveLength(
        1,
      );

      // The workflow twin arriving AFTER (the mixed-window ordering
      // where the N−1-shaped derivation lands first) mints nothing new —
      // payload.taskId is the shared decision identity.
      await run(tenantA, () =>
        notificationRepo.withTx(async (tx) => {
          await outbox.append(tx, tenantA, {
            type: "workflow.notification.requested",
            payload: {
              tenant_id: tenantA,
              workflowInstanceId: legacyReq.workflowInstanceId,
              workflowNodeId: null,
              executionTaskId: null,
              templateKey: "leave.approved",
              recipientSources: [{ type: "requester" }],
              subjectType: "leaveRequest",
              subjectId: legacyReq.id,
              employeeId: emp.id,
              facts: {
                subjectEmployeeId: emp.id,
                leaveTypeId: type.id,
                startDate: mon,
                endDate: mon,
                amount: 1,
                unit: "day",
              },
              decisionTaskId: legacyTask!.id,
              decision: "approved",
              decidedBy: mgr.userId,
            },
          });
        }),
      );
      const twinEvents = await run(tenantA, () =>
        notificationRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "workflow.notification.requested" }),
        ),
      );
      const legacyTwin = twinEvents.find(
        (e) =>
          (e.payload as Record<string, unknown>)["subjectId"] === legacyReq.id,
      )!;
      await run(tenantA, () =>
        notificationRepo.withTx((tx) =>
          notifications.deriveFromEvent(tx, legacyTwin),
        ),
      );
      mine = decisionRows(
        await feed(tenantA, reqUser.id),
        legacyReq.id,
        "leave.approved",
      );
      expect(
        mine,
        "workflow twin after domain derivation mints no second row",
      ).toHaveLength(1);

      // ── Leg 2: the critical mixed-version ordering — the N binary
      // drains the WORKFLOW event first, then the PRIOR runtime drains
      // the paired domain event. Exactly-once here is the pairing
      // invariant: the workflow-derived rows carry the DOMAIN event's
      // id, so the prior runtime's unmodified per-event dedupe hits —
      // no second row, and no schema constraint its insert can violate.
      const reverseReq = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: addDays(mon, 1),
      });
      const reverseTask = await taskOf(tenantA, reverseReq.workflowInstanceId!);
      await run(tenantA, () =>
        notificationRepo.withTx(async (tx) => {
          await outbox.append(tx, tenantA, {
            type: "workflow.notification.requested",
            payload: {
              tenant_id: tenantA,
              workflowInstanceId: reverseReq.workflowInstanceId,
              workflowNodeId: null,
              executionTaskId: null,
              templateKey: "leave.rejected",
              recipientSources: [{ type: "requester" }],
              subjectType: "leaveRequest",
              subjectId: reverseReq.id,
              employeeId: emp.id,
              facts: {
                subjectEmployeeId: emp.id,
                leaveTypeId: type.id,
                startDate: addDays(mon, 1),
                endDate: addDays(mon, 1),
                amount: 1,
                unit: "day",
              },
              decisionTaskId: reverseTask!.id,
              decision: "rejected",
              decidedBy: mgr.userId,
            },
          });
          await outbox.append(tx, tenantA, {
            type: "leave.rejected",
            payload: domainPayload(
              reverseReq,
              reverseTask!.id,
              "rejected",
              addDays(mon, 1),
            ),
          });
        }),
      );
      const reverseEvents = await run(tenantA, () =>
        notificationRepo.withTx(async (tx) => ({
          workflow: await outbox.listEvents(tx, {
            type: "workflow.notification.requested",
          }),
          domain: await outbox.listEvents(tx, { type: "leave.rejected" }),
        })),
      );
      const reverseWorkflow = reverseEvents.workflow.find(
        (e) =>
          (e.payload as Record<string, unknown>)["subjectId"] === reverseReq.id,
      )!;
      const reverseDomain = reverseEvents.domain.find(
        (e) =>
          (e.payload as Record<string, unknown>)["requestId"] === reverseReq.id,
      )!;
      // Workflow first (NEW binary) — writes the row keyed under the
      // PAIRED DOMAIN event's id, never the workflow echo's.
      await run(tenantA, () =>
        notificationRepo.withTx((tx) =>
          notifications.deriveFromEvent(tx, reverseWorkflow),
        ),
      );
      mine = decisionRows(
        await feed(tenantA, reqUser.id),
        reverseReq.id,
        "leave.rejected",
      );
      expect(mine, "workflow-first derivation writes the row").toHaveLength(1);
      expect(
        (mine[0]!.payload as Record<string, unknown>)["outboxEventId"],
        "row keyed under the domain event — the decision's identity",
      ).toBe(reverseDomain.id);
      // …the PRIOR runtime drains the domain event second: its
      // unmodified per-event dedupe hits the workflow-written row, so
      // its plain insert writes nothing — exactly-once without any
      // schema constraint the frozen binary could violate.
      const priorSecond = await priorRuntimeDrain(
        reverseDomain,
        "leave.rejected",
        { requestId: reverseReq.id, taskId: reverseTask!.id },
      );
      expect(
        priorSecond.wrote,
        "prior runtime's per-event dedupe hits — no insert attempted",
      ).toBe(false);
      mine = decisionRows(
        await feed(tenantA, reqUser.id),
        reverseReq.id,
        "leave.rejected",
      );
      expect(
        mine,
        "prior-runtime domain drain after workflow derivation mints no second row",
      ).toHaveLength(1);

      // ── Leg 3: the reverse mixed ordering — the PRIOR runtime
      // drains the domain event FIRST (rows keyed by the domain event,
      // carrying payload.taskId as the old pickRefs shape did), then
      // the NEW binary drains the workflow echo: the pairing lookup
      // finds the same domain event, both dedupe layers hit, nothing
      // new mints.
      const forwardReq = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: addDays(mon, 3),
      });
      const forwardTask = await taskOf(tenantA, forwardReq.workflowInstanceId!);
      await run(tenantA, () =>
        notificationRepo.withTx(async (tx) => {
          await outbox.append(tx, tenantA, {
            type: "workflow.notification.requested",
            payload: {
              tenant_id: tenantA,
              workflowInstanceId: forwardReq.workflowInstanceId,
              workflowNodeId: null,
              executionTaskId: null,
              templateKey: "leave.approved",
              recipientSources: [{ type: "requester" }],
              subjectType: "leaveRequest",
              subjectId: forwardReq.id,
              employeeId: emp.id,
              facts: {
                subjectEmployeeId: emp.id,
                leaveTypeId: type.id,
                startDate: addDays(mon, 3),
                endDate: addDays(mon, 3),
                amount: 1,
                unit: "day",
              },
              decisionTaskId: forwardTask!.id,
              decision: "approved",
              decidedBy: mgr.userId,
            },
          });
          await outbox.append(tx, tenantA, {
            type: "leave.approved",
            payload: domainPayload(
              forwardReq,
              forwardTask!.id,
              "approved",
              addDays(mon, 3),
            ),
          });
        }),
      );
      const forwardEvents = await run(tenantA, () =>
        notificationRepo.withTx(async (tx) => ({
          workflow: await outbox.listEvents(tx, {
            type: "workflow.notification.requested",
          }),
          domain: await outbox.listEvents(tx, { type: "leave.approved" }),
        })),
      );
      const forwardWorkflow = forwardEvents.workflow.find(
        (e) =>
          (e.payload as Record<string, unknown>)["subjectId"] === forwardReq.id,
      )!;
      const forwardDomain = forwardEvents.domain.find(
        (e) =>
          (e.payload as Record<string, unknown>)["requestId"] === forwardReq.id,
      )!;
      const priorFirst = await priorRuntimeDrain(
        forwardDomain,
        "leave.approved",
        { requestId: forwardReq.id, taskId: forwardTask!.id },
      );
      expect(
        priorFirst.wrote,
        "prior runtime mints the first derivation from zero state",
      ).toBe(true);
      mine = decisionRows(
        await feed(tenantA, reqUser.id),
        forwardReq.id,
        "leave.approved",
      );
      expect(
        mine,
        "prior-runtime-first derivation writes the row",
      ).toHaveLength(1);
      await run(tenantA, () =>
        notificationRepo.withTx((tx) =>
          notifications.deriveFromEvent(tx, forwardWorkflow),
        ),
      );
      mine = decisionRows(
        await feed(tenantA, reqUser.id),
        forwardReq.id,
        "leave.approved",
      );
      expect(
        mine,
        "workflow echo after prior-runtime derivation mints no second row",
      ).toHaveLength(1);

      // ── Leg 4: the REAL decide path end-to-end — exactly one row
      // lands although both events emit + drain, keyed under the real
      // domain event, and the workflow event carries the erasure
      // lane's top-level employeeId.
      const realReq = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: addDays(mon, 2),
      });
      const realTask = await taskOf(tenantA, realReq.workflowInstanceId!);
      await run(tenantA, () =>
        leave.decideApproval(realTask!.id, { decision: "approved" }, mgr, META),
      );
      mine = decisionRows(
        await feed(tenantA, reqUser.id),
        realReq.id,
        "leave.approved",
      );
      expect(mine, "real decide notifies exactly once").toHaveLength(1);
      const realTwin = (
        await run(tenantA, () =>
          notificationRepo.withTx((tx) =>
            outbox.listEvents(tx, {
              type: "workflow.notification.requested",
            }),
          ),
        )
      ).find(
        (e) =>
          (e.payload as Record<string, unknown>)["subjectId"] === realReq.id,
      )!;
      expect(
        (realTwin.payload as Record<string, unknown>)["employeeId"],
        "erasure lane's top-level employeeId present",
      ).toBe(emp.id);
      // The real pairing invariant — the delivered row is keyed under
      // the canonical DOMAIN event, not the workflow echo that derived
      // it, so any version's per-event dedupe converges on one identity.
      const realDomain = (
        await run(tenantA, () =>
          notificationRepo.withTx((tx) =>
            outbox.listEvents(tx, { type: "leave.approved" }),
          ),
        )
      ).find(
        (e) =>
          (e.payload as Record<string, unknown>)["requestId"] === realReq.id,
      )!;
      expect(realDomain, "real domain event emitted").toBeDefined();
      expect(
        (mine[0]!.payload as Record<string, unknown>)["outboxEventId"],
        "real decision row keyed under the domain event",
      ).toBe(realDomain.id);
    },
  );

  envIt(
    "P5-T3 round-3 — concurrent echo+domain drains serialize on the domain row lock: overlapping drains commit exactly one notification",
    { timeout: TEST_TIMEOUT },
    async () => {
      const mgrUser = await seedUser(tenantA);
      const mgrEmp = await seedEmployee(tenantA, { userId: mgrUser.id });
      const reqUser = await seedUser(tenantA);
      const { emp, type } = await seedLeaveSubject(tenantA, {
        requesterUserId: reqUser.id,
        managerEmployeeId: mgrEmp.id,
      });
      const mgr = actor(tenantA, {
        userId: mgrUser.id,
        permissions: [],
        grants: [],
      });
      const mon = midYearMonday();

      /** Emit one decision's real pair — the graph echo + the canonical
       *  domain event in ONE tx, the production emission shape. */
      const emitPair = async (
        req: { id: string; workflowInstanceId: string | null },
        taskId: string,
        startDate: string,
      ) => {
        await run(tenantA, () =>
          notificationRepo.withTx(async (tx) => {
            await outbox.append(tx, tenantA, {
              type: "workflow.notification.requested",
              payload: {
                tenant_id: tenantA,
                workflowInstanceId: req.workflowInstanceId,
                workflowNodeId: null,
                executionTaskId: null,
                templateKey: "leave.rejected",
                recipientSources: [{ type: "requester" }],
                subjectType: "leaveRequest",
                subjectId: req.id,
                employeeId: emp.id,
                facts: {
                  subjectEmployeeId: emp.id,
                  leaveTypeId: type.id,
                  startDate,
                  endDate: startDate,
                  amount: 1,
                  unit: "day",
                },
                decisionTaskId: taskId,
                decision: "rejected",
                decidedBy: mgr.userId,
              },
            });
            await outbox.append(tx, tenantA, {
              type: "leave.rejected",
              payload: {
                tenant_id: tenantA,
                requestId: req.id,
                employeeId: emp.id,
                leaveTypeId: type.id,
                period: null,
                amount: 1,
                unit: "day",
                startDate,
                endDate: startDate,
                taskId,
                assigneeEmployeeId: mgrEmp.id,
                actorId: mgr.userId,
                decidedBy: mgr.userId,
              },
            });
          }),
        );
        const events = await run(tenantA, () =>
          notificationRepo.withTx(async (tx) => ({
            echo: await outbox.listEvents(tx, {
              type: "workflow.notification.requested",
            }),
            domain: await outbox.listEvents(tx, { type: "leave.rejected" }),
          })),
        );
        return {
          echo: events.echo.find(
            (e) =>
              (e.payload as Record<string, unknown>)["subjectId"] === req.id,
          )!,
          domain: events.domain.find(
            (e) =>
              (e.payload as Record<string, unknown>)["requestId"] === req.id,
          )!,
        };
      };
      const rejectedRows = async (requestId: string) =>
        (await feed(tenantA, reqUser.id)).filter(
          (n) =>
            n.type === "leave.rejected" &&
            (n.payload as Record<string, unknown>)["requestId"] === requestId,
        );

      // ── Leg A — the deterministic two-transaction overlap (the PR
      // #93 round-3 regression): one tx holds the domain event's row
      // lock exactly as the dispatcher does (the FOR UPDATE re-check)
      // while the echo derivation races it in a second tx. The echo
      // MUST block in the pairing lookup until the holder commits; the
      // holder's committed rows then hit the echo's dedupe — no insert.
      const reqA = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: mon,
      });
      const taskA = await taskOf(tenantA, reqA.workflowInstanceId!);
      const pairA = await emitPair(reqA, taskA!.id, mon);
      let releaseHolder!: () => void;
      const holderGate = new Promise<void>((resolve) => {
        releaseHolder = resolve;
      });
      const holderDone = run(tenantA, () =>
        notificationRepo.withTx(async (tx) => {
          // The dispatcher's own posture verbatim — row lock held for
          // the handler's whole tx.
          const locked = await findOutboxEventById(tx, pairA.domain.id, true);
          expect(locked?.id).toBe(pairA.domain.id);
          await holderGate;
          // …the domain handler's write inside the same locked tx.
          await notificationRepo.insertNotifications(tx, [
            {
              userId: reqUser.id,
              type: "leave.rejected",
              channel: "inapp" as const,
              payload: {
                title: "domain-first copy",
                body: "domain-first copy",
                outboxEventId: pairA.domain.id,
                requestId: reqA.id,
                taskId: taskA!.id,
              },
            },
          ]);
        }),
      );
      let echoSettled = false;
      const echoDone = (async () => {
        try {
          await run(tenantA, () =>
            notificationRepo.withTx((tx) =>
              notifications.deriveFromEvent(tx, pairA.echo),
            ),
          );
        } finally {
          echoSettled = true;
        }
      })();
      // Ample time for the echo's resolution legs — with the pairing
      // lock it CANNOT settle before the release whatever the timing.
      await new Promise((resolve) => setTimeout(resolve, 500));
      const echoBlocked = !echoSettled;
      releaseHolder();
      await Promise.all([holderDone, echoDone]);
      expect(
        echoBlocked,
        "echo derivation blocks on the domain event row lock",
      ).toBe(true);
      expect(
        await rejectedRows(reqA.id),
        "overlapping drains commit exactly one notification",
      ).toHaveLength(1);

      // ── Leg B — the unchoreographed overlap: both derivations race
      // in the dispatcher's real posture (each tx locks its own event
      // row first, drainPending verbatim). Serialization on the domain
      // row makes exactly-once hold in EVERY interleaving, so the
      // outcome is deterministic even though the ordering is not.
      const reqB = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: addDays(mon, 1),
      });
      const taskB = await taskOf(tenantA, reqB.workflowInstanceId!);
      const pairB = await emitPair(reqB, taskB!.id, addDays(mon, 1));
      await Promise.all([
        run(tenantA, () =>
          notificationRepo.withTx(async (tx) => {
            await findOutboxEventById(tx, pairB.echo.id, true);
            await notifications.deriveFromEvent(tx, pairB.echo);
          }),
        ),
        run(tenantA, () =>
          notificationRepo.withTx(async (tx) => {
            await findOutboxEventById(tx, pairB.domain.id, true);
            await notifications.deriveFromEvent(tx, pairB.domain);
          }),
        ),
      ]);
      expect(
        await rejectedRows(reqB.id),
        "raced drains commit exactly one notification",
      ).toHaveLength(1);
    },
  );

  envIt(
    "document.expiring — the real sweep emits; owner notified; unlinked owner + sensitive doc mint nothing",
    { timeout: TEST_TIMEOUT },
    async () => {
      const ownerUser = await seedUser(tenantA);
      const ownerEmp = await seedEmployee(tenantA, { userId: ownerUser.id });
      const unlinked = await seedEmployee(tenantA, {});
      const a = actor(tenantA);
      const seedDoc = (
        employeeId: string,
        documentType: DocumentType,
        expiryDate: string,
        sensitive = false,
      ) =>
        run(tenantA, () =>
          docRepo.withTx(async (tx) => {
            const file = await docRepo.insertFileObject(tx, {
              storageKey: randomUUID(),
              bucket: "spec",
              originalName: `${documentType}.pdf`,
              sizeBytes: 4,
              status: "clean",
              uploadedBy: a.userId,
            });
            return docRepo.insertEmployeeDocument(tx, {
              employeeId,
              fileObjectId: file.id,
              documentType,
              expiryDate,
              ...(sensitive ? { sensitive: true } : {}),
            });
          }),
        );
      // All three inside the 30-day lead window: the sweep selects
      // every expiring doc — the CONSUMER's legs decide who hears.
      const doc = await seedDoc(ownerEmp.id, "visa", day(20));
      const unlinkedDoc = await seedDoc(unlinked.id, "idCopy", day(21));
      const sensitiveDoc = await seedDoc(
        ownerEmp.id,
        "certification",
        day(22),
        true,
      );

      // The REAL emitter — flush tick ensures the job rows once,
      // markDue + the second tick runs `emitExpiringDocuments`
      // verbatim (emit-once per (document,leadDays) on the outbox
      // table itself).
      await runner.tickTenant(tenantA as TenantId);
      await markDue("document.expiring");
      await runner.tickTenant(tenantA as TenantId);
      const drained = await run(tenantA, () => outbox.drainPending(tenantA));
      expect(drained.failed).toBe(0);

      const mine = (await feed(tenantA, ownerUser.id)).filter(
        (n) => n.type === "document.expiring",
      );
      expect(mine).toHaveLength(1);
      const payload = mine[0]!.payload as Record<string, unknown>;
      expect(payload["title"]).toBe("Document expiring soon");
      expect(payload["body"]).toBe(`visa expires on ${doc.expiryDate}.`);
      expect(payload["documentId"]).toBe(doc.id);

      // Per-event recipient resolution — the unlinked owner's event
      // SKIPS (no user, never a failure); the SENSITIVE document's
      // event mints nothing (§8.2's group gate withholds the very
      // metadata the row would carry — suppression at derivation).
      const events = await run(tenantA, () =>
        docRepo.withTx((tx) =>
          outbox.listEvents(tx, { type: "document.expiring" }),
        ),
      );
      const eventByDoc = new Map(
        events.map((ev) => [
          (ev.payload as Record<string, unknown>)["documentId"] as string,
          ev.id,
        ]),
      );
      // All three events MUST exist — an un-emitted fixture would
      // make the zero-recipient assertions below vacuous.
      for (const d of [doc.id, unlinkedDoc.id, sensitiveDoc.id]) {
        expect(eventByDoc.get(d), `sweep emitted for ${d}`).toBeDefined();
      }
      const recipientsOf = (documentId: string) =>
        run(tenantA, () =>
          notificationRepo.withTx((tx) =>
            notificationRepo.listNotificationRecipientIdsForEvent(
              tx,
              "document.expiring",
              eventByDoc.get(documentId)!,
            ),
          ),
        );
      expect(await recipientsOf(doc.id)).toEqual([ownerUser.id]);
      expect(
        await recipientsOf(unlinkedDoc.id),
        "unlinked owner notified",
      ).toHaveLength(0);
      expect(
        await recipientsOf(sensitiveDoc.id),
        "sensitive document notified",
      ).toHaveLength(0);
    },
  );

  envIt(
    "preference suppression is category-scoped at derivation — a disabled cell never writes the row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const mgrUser = await seedUser(tenantA);
      const mgrEmp = await seedEmployee(tenantA, { userId: mgrUser.id });
      const reqUser = await seedUser(tenantA);
      const { emp, type } = await seedLeaveSubject(tenantA, {
        requesterUserId: reqUser.id,
        managerEmployeeId: mgrEmp.id,
      });
      const mgr = actor(tenantA, {
        userId: mgrUser.id,
        permissions: [],
        grants: [],
      });

      // The assignee disabled 'approval' → leave.requested is never
      // written for them; the delegate-free request mints nothing.
      // An unrelated 'leave' cell does NOT suppress the 'approval' row
      // for the delegate (category-scoped, not user-wide).
      await suppress(tenantA, mgrUser.id, "approval");
      const mon = midYearMonday();
      const suppressed = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: addDays(mon, 14),
      });
      const mgrFeed = await feed(tenantA, mgrUser.id);
      expect(
        mgrFeed.filter(
          (n) =>
            n.type === "leave.requested" &&
            (n.payload as Record<string, unknown>)["requestId"] ===
              suppressed.id,
        ),
        "suppressed approval row was written",
      ).toHaveLength(0);

      // The requester's disabled 'leave' cell suppresses the decide
      // notification at derivation — the row never exists to read.
      await suppress(tenantA, reqUser.id, "leave");
      const req = await submitRequest(tenantA, {
        employeeId: emp.id,
        leaveTypeId: type.id,
        startDate: addDays(mon, 15),
      });
      const task = await taskOf(tenantA, req.workflowInstanceId!);
      // The assignee's 'approval' suppression doesn't block decide —
      // the task still decides; only the assignee's notification
      // surface is suppressed.
      await run(tenantA, () =>
        leave.decideApproval(task!.id, { decision: "approved" }, mgr, META),
      );
      const reqFeed = await feed(tenantA, reqUser.id);
      expect(
        reqFeed.filter(
          (n) =>
            n.type === "leave.approved" &&
            (n.payload as Record<string, unknown>)["requestId"] === req.id,
        ),
        "suppressed leave row was written",
      ).toHaveLength(0);
    },
  );
});
