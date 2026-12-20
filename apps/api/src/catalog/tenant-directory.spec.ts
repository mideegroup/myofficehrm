import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createPlatformExecutor,
  currentTenantSetting,
  deleteTenantsBySlug,
  insertTenant,
  type PlatformExecutor,
} from "@myofficehrm/db-catalog";
import type { TenantId } from "@myofficehrm/types";

import {
  closeRuntimePools,
  getRuntimePool,
} from "../shared/db/runtime-pool.js";
import { CatalogTenantDirectory } from "./tenant-directory.js";

/**
 * Platform-executor proof (spec 03 §11 — the second executor path):
 * `CatalogTenantDirectory` reads `catalog.tenants` through the platform
 * executor with NO tenant context — catalog tables are platform-global.
 * Fixtures seed + tear down through the same executor (`chk-exec-`
 * slug prefix, mirroring the migration runner's `chk-` discipline).
 *
 * DB-gated: needs CATALOG_DATABASE_URL pointing at a bootstrapped,
 * migrated database (the CI `integration` stage provides it).
 * `catalog/` cannot import `pg` — the pool comes through the shared/
 * `getRuntimePool` construction seam, exactly as production wiring does.
 */
const DB = !!process.env.CATALOG_DATABASE_URL;
const envIt = DB ? it : it.skip;

const SLUG = "chk-exec-cat";
const SLUG_DELETED = "chk-exec-cat-deleted";

let executor: PlatformExecutor;
let directory: CatalogTenantDirectory;
let tenantId: string;
let deletedTenantId: string;

beforeAll(async () => {
  if (!DB) return;
  executor = createPlatformExecutor(
    getRuntimePool(process.env.CATALOG_DATABASE_URL!),
  );
  directory = new CatalogTenantDirectory(executor);
  tenantId = await executor.run((db) =>
    insertTenant(db, { slug: SLUG, name: "Executor Check Cat" }),
  );
  deletedTenantId = await executor.run((db) =>
    insertTenant(db, {
      slug: SLUG_DELETED,
      name: "Executor Check Deleted",
      deletedAt: new Date(),
    }),
  );
});

afterAll(async () => {
  if (!DB) return;
  try {
    await executor.run((db) => deleteTenantsBySlug(db, [SLUG, SLUG_DELETED]));
  } finally {
    await closeRuntimePools();
  }
});

describe("platform executor — no tenant context ever (adr/0007)", () => {
  envIt("app.current_tenant_id is unset inside run()", async () => {
    expect(await executor.run((db) => currentTenantSetting(db))).toBe("");
  });

  envIt("…and stays unset inside transaction()", async () => {
    expect(await executor.transaction((tx) => currentTenantSetting(tx))).toBe(
      "",
    );
  });
});

describe("CatalogTenantDirectory — the TENANT_DIRECTORY seam", () => {
  envIt("findTenantBySlug resolves the active tenant row", async () => {
    const record = await directory.findTenantBySlug(SLUG);
    expect(record).toMatchObject({
      id: tenantId,
      slug: SLUG,
      name: "Executor Check Cat",
      status: "active",
      isolationTier: "shared",
      dbClusterKey: "default",
    });
  });

  envIt(
    "findTenantById resolves the same row with placement metadata",
    async () => {
      const record = await directory.findTenantById(tenantId as TenantId);
      expect(record).toMatchObject({
        slug: SLUG,
        isolationTier: "shared",
        dbClusterKey: "default",
      });
    },
  );

  envIt(
    "listActiveTenants returns placement metadata for claim fan-out",
    async () => {
      const rows = await directory.listActiveTenants();
      expect(rows.find((r) => r.id === tenantId)).toMatchObject({
        slug: SLUG,
        isolationTier: "shared",
        dbClusterKey: "default",
      });
    },
  );

  envIt("soft-deleted tenants never resolve", async () => {
    expect(await directory.findTenantBySlug(SLUG_DELETED)).toBeUndefined();
    expect(
      await directory.findTenantById(deletedTenantId as TenantId),
    ).toBeUndefined();
  });

  envIt(
    "unknown slugs resolve to undefined (the resolver then fails closed)",
    async () => {
      expect(
        await directory.findTenantBySlug("chk-exec-no-such-tenant"),
      ).toBeUndefined();
    },
  );
});
