import "reflect-metadata";

import { randomUUID } from "node:crypto";

import {
  Global,
  HttpException,
  Module,
  type ArgumentsHost,
  type INestApplicationContext,
} from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import type { Request, Response } from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import type { AuthPrincipal } from "./shared/auth/principal.js";
import { AuthRepository } from "./shared/auth/auth.repository.js";
import { RecordLockService } from "./shared/concurrency/record-lock.service.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import { CanonExceptionFilter } from "./shared/errors/canon-exception.filter.js";
import { ConcurrentModificationException } from "./shared/errors/concurrent-modification.js";
import { StudioRepository } from "./shared/studio/studio.repository.js";
import {
  TENANT_EXECUTOR,
  type TenantExecutor,
} from "./shared/db/tenant-executor.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import { contendForAuditChain } from "./shared/testing/concurrency/audit-chain-contention.js";
import {
  recordLockChecks,
  type LockUser,
} from "./shared/testing/concurrency/record-lock-checks.js";
import {
  seedSystemPrincipalFixture,
  SYSTEM_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import {
  MENU_RECORD_TYPE,
  StudioMenusService,
  type MenuDefinitionDetail,
} from "./studio/studio-menus.service.js";

/**
 * `02` §10.1 — the Studio MENUS surface as the contract's first consumer.
 * Direct writes (rename, content saves, status/visibility flips) take
 * `expectedRowversion`: stale → `409
 * STUDIO_MENU_CONCURRENT_MODIFICATION` whose `current` is the endpoint's
 * normal read DTO (the same `get` projection the client loaded); fresh →
 * the write lands and the token moves; absent → unchanged behavior (the
 * precondition is not mandatory yet — per-surface rollout). The editing
 * copy is shared by every Studio editor, so its saves, publish and discard
 * all rest on this check; the record lock (`studio.menu`, last describe)
 * only coordinates people.
 * Import-apply is the declared unguarded lane — no precondition — but its
 * writes still bump the landing row's token, so a concurrent editing
 * session's next save meets the 409 instead of silently overwriting the
 * imported content.
 */

const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
if (DB && !process.env.KMS_MASTER_KEY)
  process.env.KMS_MASTER_KEY = "ab".repeat(32);
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;
const CONFLICT = "STUDIO_MENU_CONCURRENT_MODIFICATION";

let app: INestApplicationContext;
let context: TenantContext;
let authRepo: AuthRepository;
let menus: StudioMenusService;
let repo: StudioRepository;
const cleanup: string[] = [];

async function boot() {
  const [{ SharedModule }, { StudioModule }, { HrmModule }] = await Promise.all(
    [
      import("./shared/shared.module.js"),
      import("./studio/studio.module.js"),
      import("./hrm/hrm.module.js"),
    ],
  );
  @Global()
  @Module({
    providers: [
      {
        provide: TenantDekService,
        useFactory: () =>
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
    imports: [SharedModule, HrmModule, StudioModule, SpecCryptoModule],
  })
  class TestModule {}
  const ctx = await NestFactory.createApplicationContext(TestModule, {
    logger: false,
    abortOnError: false,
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

/** A tenant with real (fictional) principal rows, so `updatedBy` resolves
 *  to a display name exactly as the read DTO projects it. */
async function freshTenant(...names: string[]) {
  const tenantId = randomUUID();
  const users = await run(tenantId, async () => {
    await seedSystemPrincipalFixture(authRepo);
    const rows = [];
    for (const name of names) {
      const email = `menu-rv-${randomUUID()}@spec.invalid`;
      rows.push(
        await authRepo.createUser({
          platformUserId: randomUUID(),
          email,
          normalizedEmail: email,
          displayName: name,
          status: "active",
          createdBy: SYSTEM_PRINCIPAL_ID,
        }),
      );
    }
    return rows;
  });
  cleanup.push(tenantId);
  const actors = users.map((user) =>
    actor(tenantId, user.id, user.platformUserId ?? randomUUID()),
  );
  return { tenantId, actors, users };
}

function actor(
  tenantId: string,
  userId: string,
  accountId: string,
): AuthPrincipal {
  return {
    userId: userId as UserId,
    accountId,
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: randomUUID(),
    tenantId: tenantId as TenantId,
    user: {
      email: "menu-rv@example.invalid",
      displayName: "Menu RV",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: new Set([
      "studio:read",
      "studio:write",
      "studio:publish",
      "studio:archive",
      "studio:restore",
      "studio:purge",
    ]),
    roles: new Set(["tenant-admin"]),
    scope: { grants: [] },
  };
}

function code(error: unknown): string | undefined {
  if (!(error instanceof HttpException)) return undefined;
  const body = error.getResponse();
  return typeof body === "object" && body !== null
    ? ((body as Record<string, unknown>)["code"] as string | undefined)
    : undefined;
}

/** Awaits the expected 409 and returns the exception carrying `current`
 *  — the fixture actors hold `studio:read`, so the projection embeds. */
async function expectConflict(promise: Promise<unknown>): Promise<
  ConcurrentModificationException<MenuDefinitionDetail> & {
    current: MenuDefinitionDetail;
  }
> {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ConcurrentModificationException);
  const conflict = err as ConcurrentModificationException<MenuDefinitionDetail>;
  expect(conflict.getStatus()).toBe(409);
  expect(code(conflict)).toBe(CONFLICT);
  expect(conflict.current).toBeDefined();
  return conflict as ConcurrentModificationException<MenuDefinitionDetail> & {
    current: MenuDefinitionDetail;
  };
}

/** The wire body the canon filter emits for an exception. */
function wireBody(exception: unknown): Record<string, unknown> {
  const response = {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  };
  const request = { requestId: "req-menu-rv", get: vi.fn() };
  new CanonExceptionFilter().catch(exception, {
    switchToHttp: () => ({
      getRequest: () => request as unknown as Request,
      getResponse: () => response as unknown as Response,
      getNext: () => undefined,
    }),
  } as ArgumentsHost);
  expect(response.status).toHaveBeenCalledWith(409);
  return response.json.mock.calls[0]?.[0] as Record<string, unknown>;
}

const item = (key: string, label: string, position: number) => ({
  key,
  label,
  position,
  routeId: "leave",
  requiredModule: "leave",
});

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.AUTH_TOTP_ENCRYPTION_KEY ??= "ab".repeat(32);
  app = await boot();
  context = app.get(TenantContext);
  authRepo = app.get(AuthRepository);
  menus = app.get(StudioMenusService);
  repo = app.get(StudioRepository);
});
afterAll(async () => {
  if (!DB) return;
  try {
    for (const tenantId of cleanup) {
      await run(tenantId, () => repo.withTx((tx) => repo.purgeStudioData(tx)));
    }
  } finally {
    await app?.close();
  }
});

describe("02 §10.1 — studio menus optimistic concurrency", () => {
  envIt(
    "rename: stale token → 409 with `current` = the read DTO; fresh → lands + token moves; absent → unchanged",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors, users } = await freshTenant(
        "Ada Writer",
        "Bo Stale",
      );
      const [ada, bo] = actors as [AuthPrincipal, AuthPrincipal];
      await run(tenantId, async () => {
        const created = await menus.create({ name: "Concurrency nav" }, ada);
        expect(created.rowversion).toBeGreaterThan(0);
        expect(created.updatedBy).toEqual({
          id: ada.userId,
          name: "Ada Writer",
        });
        // Both "tabs" load the same baseline.
        const loaded = await menus.get(created.id, bo);
        const base = loaded.rowversion;

        const theirs = await menus.rename(
          created.id,
          { name: "Theirs", expectedRowversion: base },
          ada,
        );
        expect(theirs.rowversion).toBe(base + 1);

        const conflict = await expectConflict(
          menus.rename(
            created.id,
            { name: "Mine", expectedRowversion: base },
            bo,
          ),
        );
        // `current` is the endpoint's NORMAL read DTO — the shape the
        // client loaded — and carries the other write + its writer.
        expect(conflict.current).toEqual(await menus.get(created.id, bo));
        expect(Object.keys(conflict.current).sort()).toEqual(
          Object.keys(loaded).sort(),
        );
        expect(conflict.current.name).toBe("Theirs");
        expect(conflict.current.rowversion).toBe(base + 1);
        expect(conflict.current.updatedBy).toEqual({
          id: users[0]!.id,
          name: "Ada Writer",
        });
        const body = wireBody(conflict);
        expect((body["error"] as { code: string }).code).toBe(CONFLICT);
        expect(body["current"]).toBe(conflict.current);

        // Nothing landed from the stale save.
        const after = await menus.get(created.id, bo);
        expect(after.name).toBe("Theirs");
        expect(after.rowversion).toBe(base + 1);

        // Keep-mine retry with the fresh token lands and moves it.
        const mine = await menus.rename(
          created.id,
          { name: "Mine", expectedRowversion: conflict.current.rowversion },
          bo,
        );
        expect(mine.name).toBe("Mine");
        expect(mine.rowversion).toBe(base + 2);
        expect(mine.updatedBy).toEqual({ id: users[1]!.id, name: "Bo Stale" });

        // Absent token → unchanged behavior (not mandatory yet).
        const unguarded = await menus.rename(
          created.id,
          { name: "No precondition" },
          ada,
        );
        expect(unguarded.name).toBe("No precondition");
        expect(unguarded.rowversion).toBe(base + 3);

        // A stale token rejects even a no-op rename.
        await expectConflict(
          menus.rename(
            created.id,
            { name: "No precondition", expectedRowversion: base },
            ada,
          ),
        );
      });
    },
  );

  envIt(
    "workspace content save — two tabs of the SAME user: the stale save 409s, a tokenless publish stays untouched",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors, users } = await freshTenant("Owner One");
      const [owner] = actors as [AuthPrincipal];
      await run(tenantId, async () => {
        const created = await menus.create({ name: "Workspace nav" }, owner);
        await menus.patch(
          created.id,
          { items: [item("seed-page", "Seed page", 1)] },
          owner,
        );
        const published = await menus.publish(created.id, owner);
        const workspace = await menus.edit(created.id, owner);
        expect(workspace.isWorkspace).toBe(true);
        expect(workspace.updatedBy?.id).toBe(owner.userId);
        const base = workspace.rowversion;

        // Tab A saves first.
        const tabA = await menus.patch(
          workspace.id,
          {
            items: [item("tab-a-page", "Tab A page", 1)],
            expectedRowversion: base,
          },
          owner,
        );
        expect(tabA.rowversion).toBe(base + 1);

        // Tab B (same user, same lock) saves from the stale baseline.
        const conflict = await expectConflict(
          menus.patch(
            workspace.id,
            {
              items: [item("tab-b-page", "Tab B page", 1)],
              expectedRowversion: base,
            },
            owner,
          ),
        );
        expect(conflict.current).toEqual(await menus.get(workspace.id, owner));
        expect(conflict.current.isWorkspace).toBe(true);
        expect(conflict.current.rowversion).toBe(base + 1);
        expect(
          (conflict.current.items as { key: string }[]).map((i) => i.key),
        ).toEqual(["tab-a-page"]);
        // The writer is the caller themself — the "another window" case.
        expect(conflict.current.updatedBy).toEqual({
          id: users[0]!.id,
          name: "Owner One",
        });

        // Tab A's content survived the rejected save.
        const stored = await menus.get(workspace.id, owner);
        expect((stored.items as { key: string }[]).map((i) => i.key)).toEqual([
          "tab-a-page",
        ]);

        // Keep-mine retry with the fresh token lands.
        const retried = await menus.patch(
          workspace.id,
          {
            items: [item("tab-b-page", "Tab B page", 1)],
            expectedRowversion: conflict.current.rowversion,
          },
          owner,
        );
        expect(retried.rowversion).toBe(base + 2);

        // Publish without a token still overwrites in place with the
        // traceability bump.
        const overwritten = await menus.publish(workspace.id, owner);
        expect(overwritten.id).toBe(created.id);
        expect(overwritten.version).toBe(published.version + 1);
      });
    },
  );

  envIt(
    "draft content, status + visibility flips, and import-apply honor the precondition; a workspace token never vouches for the canonical record",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Flip Writer");
      const [a] = actors as [AuthPrincipal];
      await run(tenantId, async () => {
        // Draft canonical content save (edited in place).
        const draft = await menus.create({ name: "Flip nav" }, a);
        const stale = draft.rowversion;
        await menus.patch(
          draft.id,
          { items: [item("first", "First", 1)], expectedRowversion: stale },
          a,
        );
        await expectConflict(
          menus.patch(
            draft.id,
            { items: [item("second", "Second", 1)], expectedRowversion: stale },
            a,
          ),
        );

        // Unpublish — stale rejects, fresh flips.
        const published = await menus.publish(draft.id, a);
        await expectConflict(
          menus.unpublish(draft.id, a, { expectedRowversion: stale }),
        );
        expect((await menus.get(draft.id, a)).status).toBe("published");
        const suspended = await menus.unpublish(draft.id, a, {
          expectedRowversion: published.rowversion,
        });
        expect(suspended.status).toBe("suspended");

        // A canonical-record write addressed through the workspace id with
        // a precondition is refused — the token names the addressed row.
        const workspace = await menus.edit(draft.id, a);
        const viaWorkspace = await menus
          .rename(
            workspace.id,
            { name: "Via workspace", expectedRowversion: workspace.rowversion },
            a,
          )
          .catch((e: unknown) => e);
        expect(code(viaWorkspace)).toBe("STUDIO_DEF_STATE_INVALID");

        // Archive — the stale check fails fast BEFORE the workspace is
        // destroyed (no dependent write ran).
        await expectConflict(
          menus.archive(draft.id, a, { expectedRowversion: stale }),
        );
        expect((await menus.get(draft.id, a)).workspaceId).toBe(workspace.id);
        const canonical = await menus.get(draft.id, a);
        const archived = await menus.archive(draft.id, a, {
          expectedRowversion: canonical.rowversion,
        });
        expect(archived.deletedAt).not.toBeNull();
        expect(archived.workspaceId).toBeNull();

        // Restore (menus' override) — stale rejects, fresh restores.
        await expectConflict(
          menus.restore(draft.id, a, undefined, { expectedRowversion: stale }),
        );
        const restored = await menus.restore(draft.id, a, undefined, {
          expectedRowversion: archived.rowversion,
        });
        expect(restored.deletedAt).toBeNull();

        // Import-apply is the declared unguarded lane: no precondition,
        // the bundle's content lands as a deliberate overwrite. The
        // artifact here is ever-published with no open workspace, so the
        // import checks out a fresh editing copy.
        const landed = await repo.withTx((tx) =>
          menus.applyImport(
            tx,
            {
              key: restored.key,
              name: "Flip nav",
              content: { items: [item("imported", "Imported", 1)] },
            },
            a,
          ),
        );
        expect(landed.action).toBe("import-to-workspace");
      });
    },
  );

  envIt(
    "stale-token ordering: a first publish in another window 409s the stale save with `current`; the fresh retry is state-invalid, never writable",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Race Writer");
      const [a] = actors as [AuthPrincipal];
      await run(tenantId, async () => {
        /* Two windows load the same draft. Window one publishes it — the
         * first publish RETAINS the canonical row and advances its
         * rowversion. Window two's save still carries the draft-era
         * token: it must learn the row moved (409 + current), not a
         * bare lifecycle refusal that strands the editor without the
         * §10.1 envelope. */
        const draft = await menus.create({ name: "Race nav" }, a);
        const seeded = await menus.patch(
          draft.id,
          { items: [item("seed", "Seed", 1)] },
          a,
        );
        const loaded = await menus.get(draft.id, a);
        expect(loaded.rowversion).toBe(seeded.rowversion);

        const published = await menus.publish(draft.id, a);
        expect(published.status).toBe("published");

        const conflict = await expectConflict(
          menus.patch(
            draft.id,
            {
              items: [item("late", "Late", 1)],
              expectedRowversion: loaded.rowversion,
            },
            a,
          ),
        );
        expect(conflict.current.status).toBe("published");
        expect(conflict.current.rowversion).toBe(published.rowversion);
        expect(conflict.current).toEqual(await menus.get(draft.id, a));

        /* Retrying with the FRESH token the 409 just handed back hits the
         * lifecycle guard: published content is frozen and receiving
         * `current` must not make an invalid write writable. */
        const retry = await menus
          .patch(
            draft.id,
            {
              items: [item("late", "Late", 1)],
              expectedRowversion: conflict.current.rowversion,
            },
            a,
          )
          .catch((e: unknown) => e);
        expect(code(retry)).toBe("STUDIO_DEF_STATE_INVALID");
      });
    },
  );

  envIt(
    "stale-token ordering on visibility flips: re-unpublishing with the pre-flip token 409s; with the fresh token it is state-invalid",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Flip Racer");
      const [a] = actors as [AuthPrincipal];
      await run(tenantId, async () => {
        const draft = await menus.create({ name: "Flip race nav" }, a);
        await menus.patch(draft.id, { items: [item("seed", "Seed", 1)] }, a);
        const published = await menus.publish(draft.id, a);
        const suspended = await menus.unpublish(draft.id, a, {
          expectedRowversion: published.rowversion,
        });
        expect(suspended.status).toBe("suspended");

        /* The publish-era token is now stale: the repeat unpublish must
         * 409 with `current` rather than report the state refusal. */
        const conflict = await expectConflict(
          menus.unpublish(draft.id, a, {
            expectedRowversion: published.rowversion,
          }),
        );
        expect(conflict.current.status).toBe("suspended");
        expect(conflict.current.rowversion).toBe(suspended.rowversion);

        /* Fresh token + ineligible state → the lifecycle guard speaks. */
        const retry = await menus
          .unpublish(draft.id, a, {
            expectedRowversion: conflict.current.rowversion,
          })
          .catch((e: unknown) => e);
        expect(code(retry)).toBe("STUDIO_DEF_STATE_INVALID");
      });
    },
  );

  envIt(
    "import overwrite bumps the workspace token — the editing session's next save 409s instead of silently replacing the imported content",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Import Writer");
      const [a] = actors as [AuthPrincipal];
      await run(tenantId, async () => {
        const created = await menus.create({ name: "Import lane nav" }, a);
        await menus.patch(created.id, { items: [item("seed", "Seed", 1)] }, a);
        await menus.publish(created.id, a);
        const workspace = await menus.edit(created.id, a);
        const base = workspace.rowversion;

        /* The lane itself is unguarded — applying the bundle is a
         * deliberate overwrite and needs no token… */
        const landed = await repo.withTx((tx) =>
          menus.applyImport(
            tx,
            {
              key: created.key,
              name: "Import lane nav",
              content: { items: [item("imported", "Imported", 1)] },
            },
            a,
          ),
        );
        expect(landed.action).toBe("import-to-workspace");

        /* …but the overwrite is a write of the workspace row, so the
         * editing session holding the pre-import token learns the world
         * moved — the 409 carries the imported content as `current`. */
        const conflict = await expectConflict(
          menus.patch(
            workspace.id,
            {
              items: [item("session", "Session edit", 1)],
              expectedRowversion: base,
            },
            a,
          ),
        );
        expect(conflict.current.isWorkspace).toBe(true);
        expect(
          (conflict.current.items as { key: string }[]).map((i) => i.key),
        ).toEqual(["imported"]);
        const detail = await menus.get(workspace.id, a);
        expect(detail.rowversion).toBeGreaterThan(base);
      });
    },
  );

  envIt(
    "the conflict projection embeds only for read-authorized callers — a write-only caller's fabricated staleness oracles nothing, archived rows included (CWE-862)",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Read Writer");
      const [a] = actors as [AuthPrincipal];
      /* `studio:write` without `studio:read` — the write-only principal
       * (an automation/api key shape). Detail reads are denied to it at
       * the controller; the conflict payload must not become the back
       * door. */
      const writeOnly: AuthPrincipal = {
        ...a,
        permissions: new Set(
          [...a.permissions].filter((p) => p !== "studio:read"),
        ),
      };
      await run(tenantId, async () => {
        const created = await menus.create({ name: "Oracle nav" }, a);
        await menus.patch(
          created.id,
          { items: [item("secret", "Secret item", 1)] },
          a,
        );
        await menus.publish(created.id, a);

        /* The oracle needs no prior read: any wrong token value is
         * fabricated staleness by construction. The write-only caller
         * still learns the row moved — that IS the write path's own
         * semantics — but the projection never leaves the process. */
        const bare = await menus
          .unpublish(created.id, writeOnly, { expectedRowversion: 1 })
          .catch((e: unknown) => e);
        expect(bare).toBeInstanceOf(ConcurrentModificationException);
        const bareConflict = bare as ConcurrentModificationException;
        expect(code(bareConflict)).toBe(CONFLICT);
        expect(bareConflict.current).toBeUndefined();
        const bareBody = wireBody(bareConflict);
        expect(bareBody).not.toHaveProperty("current");
        expect((bareBody["error"] as { code: string }).code).toBe(CONFLICT);
        expect(JSON.stringify(bareBody)).not.toContain("Secret item");

        /* Nothing landed — the write itself stays rejected. */
        expect((await menus.get(created.id, a)).status).toBe("published");

        /* The interactive editor (read + write) gets the full envelope
         * for the same stale write — the merge UX is unchanged. */
        const full = await expectConflict(
          menus.unpublish(created.id, a, { expectedRowversion: 1 }),
        );
        expect(full.current.status).toBe("published");
        expect(
          (full.current.items as { key: string }[]).map((i) => i.key),
        ).toEqual(["secret"]);

        /* The reviewer's escalation: archived content is deliberately
         * withdrawn — the write-only caller cannot unpublish it (state)
         * and must not read it through the conflict either. */
        const live = await menus.get(created.id, a);
        const suspended = await menus.unpublish(created.id, a, {
          expectedRowversion: live.rowversion,
        });
        await menus.archive(created.id, a, {
          expectedRowversion: suspended.rowversion,
        });
        const archivedBare = await menus
          .unpublish(created.id, writeOnly, { expectedRowversion: 1 })
          .catch((e: unknown) => e);
        expect(archivedBare).toBeInstanceOf(ConcurrentModificationException);
        expect(
          (archivedBare as ConcurrentModificationException).current,
        ).toBeUndefined();
        expect(JSON.stringify(wireBody(archivedBare))).not.toContain(
          "Secret item",
        );

        /* …while the read-authorized caller still receives the archived
         * projection as `current` — the stale-before-state ordering is
         * unchanged for editors. */
        const archivedFull = await expectConflict(
          menus.unpublish(created.id, a, { expectedRowversion: 1 }),
        );
        expect(archivedFull.current.deletedAt).not.toBeNull();
      });
    },
  );
});

describe("the editing copy is guarded by rowversion, whoever writes it", () => {
  /** A published menu with an open editing copy, and two Studio editors. */
  const openCopy = async (a: AuthPrincipal) => {
    const created = await menus.create({ name: "Shared nav" }, a);
    await menus.patch(created.id, { items: [item("live", "Live", 1)] }, a);
    await menus.publish(created.id, a);
    return { id: created.id, copy: await menus.edit(created.id, a) };
  };
  const keys = (detail: MenuDefinitionDetail) =>
    (detail.items as { key: string }[]).map((i) => i.key);

  envIt(
    "a second user's stale save, publish and discard are refused, and the copy stays as the first user left it",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Ada", "Bo");
      const [ada, bo] = actors as [AuthPrincipal, AuthPrincipal];
      await run(tenantId, async () => {
        const { id, copy } = await openCopy(ada);
        const stale = { expectedRowversion: copy.rowversion };
        const saved = await menus.patch(
          copy.id,
          { items: [item("ada", "Ada", 1)], ...stale },
          ada,
        );

        const refused = [
          await expectConflict(
            menus.patch(
              copy.id,
              { items: [item("bo", "Bo", 1)], ...stale },
              bo,
            ),
          ),
          await expectConflict(menus.publish(copy.id, bo, stale)),
          await expectConflict(menus.cancelEdit(copy.id, bo, stale)),
        ];
        for (const { current } of refused) {
          expect(current.id).toBe(copy.id);
          expect(keys(current)).toEqual(["ada"]);
          expect(current.updatedBy?.name).toBe("Ada");
        }
        expect(await menus.get(copy.id, bo)).toEqual(saved);
        expect(keys(await menus.get(id, bo))).toEqual(["live"]);

        const published = await menus.publish(copy.id, bo, {
          expectedRowversion: saved.rowversion,
        });
        expect(keys(published)).toEqual(["ada"]);
      });
    },
  );

  envIt(
    "the canonical record's token never publishes or discards an editing copy the caller has not seen",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Ada");
      const [ada] = actors as [AuthPrincipal];
      await run(tenantId, async () => {
        const { id, copy } = await openCopy(ada);
        const { rowversion } = await menus.get(id, ada);
        for (const act of [
          menus.publish(id, ada, { expectedRowversion: rowversion }),
          menus.cancelEdit(id, ada, { expectedRowversion: rowversion }),
        ]) {
          expect(code(await act.catch((e: unknown) => e))).toBe(
            "STUDIO_DEF_STATE_INVALID",
          );
        }
        expect(await menus.get(copy.id, ada)).toEqual(copy);
      });
    },
  );
});

describe("imports meeting an editor", () => {
  const importInto = (key: string, name: string, actor: AuthPrincipal) =>
    repo.withTx((tx) =>
      menus.applyImport(
        tx,
        { key, name, content: { items: [item("imported", "Imported", 1)] } },
        actor,
      ),
    );

  envIt(
    "a save answers with exactly what it wrote, so publishing it cannot take along an import that landed right after",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Ada", "Bo");
      const [ada, bo] = actors as [AuthPrincipal, AuthPrincipal];
      await run(tenantId, async () => {
        const created = await menus.create({ name: "Race nav" }, ada);
        await menus.publish(created.id, ada);
        const copy = await menus.edit(created.id, ada);

        /* The import commits between the save's commit and its answer. */
        const withTx = repo.withTx.bind(repo);
        const spy = vi.spyOn(repo, "withTx").mockImplementationOnce((async (
          work: Parameters<typeof withTx>[0],
        ) => {
          const result = await withTx(work);
          await importInto(created.key, "Race nav", bo);
          return result;
        }) as typeof repo.withTx);
        const saved = await menus
          .patch(
            copy.id,
            {
              items: [item("ada", "Ada", 1)],
              expectedRowversion: copy.rowversion,
            },
            ada,
          )
          .finally(() => spy.mockRestore());

        expect(saved.rowversion).toBe(copy.rowversion + 1);
        expect((saved.items as { key: string }[]).map((i) => i.key)).toEqual([
          "ada",
        ]);
        const { current } = await expectConflict(
          menus.publish(copy.id, ada, { expectedRowversion: saved.rowversion }),
        );
        expect((current.items as { key: string }[]).map((i) => i.key)).toEqual([
          "imported",
        ]);
      });
    },
  );

  envIt(
    "a copy imported into an archived menu is discardable by version, though the menu cannot be locked",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Ada");
      const [ada] = actors as [AuthPrincipal];
      await run(tenantId, async () => {
        const created = await menus.create({ name: "Archived nav" }, ada);
        await menus.publish(created.id, ada);
        await menus.unpublish(created.id, ada);
        await menus.archive(created.id, ada);
        const landed = await importInto(created.key, "Archived nav", ada);
        expect(landed.action).toBe("import-to-workspace");

        const refused = await app
          .get(RecordLockService)
          .take({ recordType: MENU_RECORD_TYPE, recordId: created.id }, ada, {})
          .catch((e: unknown) => e);
        expect(code(refused)).toBe("STUDIO_DEF_STATE_INVALID");

        const copy = await menus.get(landed.definitionId, ada);
        const left = await menus.cancelEdit(copy.id, ada, {
          expectedRowversion: copy.rowversion,
          expectedVisibility: "archived",
        });
        expect(left.id).toBe(created.id);
        expect(left.workspaceId).toBeNull();
        expect(left.deletedAt).not.toBeNull();
      });
    },
  );

  envIt(
    "a discard reviewed while the menu was archived is refused once someone restored and locked it, though the copy never changed",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { tenantId, actors } = await freshTenant("Ada", "Bo");
      const [ada, bo] = actors as [AuthPrincipal, AuthPrincipal];
      await run(tenantId, async () => {
        const created = await menus.create({ name: "Restored nav" }, ada);
        await menus.publish(created.id, ada);
        await menus.unpublish(created.id, ada);
        await menus.archive(created.id, ada);
        const landed = await importInto(created.key, "Restored nav", ada);
        const reviewed = await menus.get(landed.definitionId, ada);

        await menus.restore(created.id, bo);
        await app
          .get(RecordLockService)
          .take({ recordType: MENU_RECORD_TYPE, recordId: created.id }, bo, {});
        const editing = await menus.get(landed.definitionId, bo);
        expect(editing.rowversion).toBe(reviewed.rowversion);

        const refused = await menus
          .cancelEdit(reviewed.id, ada, {
            expectedRowversion: reviewed.rowversion,
            expectedVisibility: "archived",
          })
          .catch((e: unknown) => e);
        expect(code(refused)).toBe("STUDIO_DEF_STATE_INVALID");
        expect(await menus.get(reviewed.id, bo)).toEqual(editing);
      });
    },
  );
});

describe("the menu's record lock", () => {
  let tenantId: string;
  let users: Record<LockUser, AuthPrincipal>;
  beforeAll(async () => {
    if (!DB) return;
    const fresh = await freshTenant("Ada", "Bo");
    tenantId = fresh.tenantId;
    const [editor, otherEditor] = fresh.actors as [
      AuthPrincipal,
      AuthPrincipal,
    ];
    users = {
      editor,
      otherEditor,
      nonEditor: { ...otherEditor, permissions: new Set(["studio:read"]) },
    };
  });

  const locks = () => app.get(RecordLockService);
  const key = (recordId: string) => ({
    recordType: MENU_RECORD_TYPE,
    recordId,
  });
  const inTenant = <T>(fn: () => Promise<T>) => run(tenantId, fn);
  const create = () =>
    inTenant(() => menus.create({ name: `Nav ${randomUUID()}` }, users.editor));
  const take = (id: string, user: LockUser) =>
    inTenant(() => locks().take(key(id), users[user], {}));
  const lockOf = async (id: string) =>
    (await inTenant(() => locks().list({ limit: 1, q: id }))).items[0];
  const forceUnlock = (lockId: string) =>
    inTenant(() => locks().forceUnlock(lockId, users.otherEditor, {}));

  for (const check of recordLockChecks({
    create: async () => (await create()).id,
    take,
    release: (id, user) =>
      inTenant(() => locks().release(key(id), users[user])),
    lockOf,
    saveAsOtherEditor: (id) =>
      inTenant(async () =>
        menus.patch(
          id,
          {
            items: [item("other", "Other", 1)],
            expectedRowversion: (await menus.get(id, users.otherEditor))
              .rowversion,
          },
          users.otherEditor,
        ),
      ),
    forceUnlock,
    contend: (steps) =>
      inTenant(() =>
        contendForAuditChain(
          app.get<TenantExecutor>(TENANT_EXECUTOR),
          tenantId,
          steps,
        ),
      ),
    /* Purging starts from an archived menu, which nobody can lock. */
    removals: [
      {
        name: "archived",
        remove: (id) => inTenant(() => menus.archive(id, users.editor)),
      },
      {
        name: "deleted",
        remove: (id) => inTenant(() => menus.hardDelete(id, users.editor)),
      },
    ],
  })) {
    envIt(check.name, { timeout: TEST_TIMEOUT }, check.run);
  }

  envIt(
    "force-unlocking leaves the editing copy exactly as it was, and the next editor continues it",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { id } = await create();
      await inTenant(() => menus.publish(id, users.editor));
      const lock = await take(id, "editor");
      const copy = await inTenant(async () => {
        const opened = await menus.edit(id, users.editor);
        return menus.patch(
          opened.id,
          { items: [item("draft", "Draft", 1)] },
          users.editor,
        );
      });

      await forceUnlock(lock.id);
      expect(await lockOf(id)).toBeUndefined();
      expect(
        await inTenant(() => menus.get(copy.id, users.otherEditor)),
      ).toEqual(copy);

      await take(id, "otherEditor");
      const theirs = await inTenant(() =>
        menus.patch(
          copy.id,
          {
            items: [item("theirs", "Theirs", 1)],
            expectedRowversion: copy.rowversion,
          },
          users.otherEditor,
        ),
      );
      /* The first user's page still believes it is editing. */
      const conflict = await inTenant(() =>
        expectConflict(
          menus.patch(
            copy.id,
            {
              items: [item("late", "Late", 1)],
              expectedRowversion: copy.rowversion,
            },
            users.editor,
          ),
        ),
      );
      expect(conflict.current).toEqual(theirs);
    },
  );

  envIt(
    "releasing the lock keeps the editing copy; the lock is on the menu, never on the copy",
    { timeout: TEST_TIMEOUT },
    async () => {
      const { id } = await create();
      await inTenant(() => menus.publish(id, users.editor));
      await take(id, "editor");
      const copy = await inTenant(() => menus.edit(id, users.editor));
      const refused = await take(copy.id, "otherEditor").catch(
        (e: unknown) => e,
      );
      expect(code(refused)).toBe("STUDIO_DEF_NOT_FOUND");

      await inTenant(() => locks().release(key(id), users.editor));
      expect(await inTenant(() => menus.get(copy.id, users.editor))).toEqual(
        copy,
      );
    },
  );
});
