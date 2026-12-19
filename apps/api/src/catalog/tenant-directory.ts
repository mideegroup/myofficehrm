import { Inject, Injectable } from "@nestjs/common";

import {
  listActiveTenants,
  selectTenantById,
  selectTenantBySlug,
  type PlatformExecutor,
} from "@myofficehrm/db-catalog";
import type { TenantId } from "@myofficehrm/types";

import type {
  TenantDirectory,
  TenantRecord,
} from "../shared/tenancy/tenant-directory.js";
import { PLATFORM_EXECUTOR } from "./platform-executor.js";

/**
 * `TENANT_DIRECTORY` implementation — the narrow catalog-read seam the
 * shared/ tenant resolver consumes (spec 02 §4). Reads `catalog.tenants`
 * through the platform executor ONLY: `shared/` defines the port,
 * `catalog/` implements it — the platform executor never crosses into
 * `shared/`'s import graph. Query composition lives in the db-catalog
 * package (`catalog/` cannot import `drizzle-orm` — driver denylist).
 */
@Injectable()
export class CatalogTenantDirectory implements TenantDirectory {
  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly executor: PlatformExecutor,
  ) {}

  findTenantById(id: TenantId): Promise<TenantRecord | undefined> {
    return this.executor.run(async (db) => {
      const row = await selectTenantById(db, id);
      return toRecord(row);
    });
  }

  findTenantBySlug(slug: string): Promise<TenantRecord | undefined> {
    return this.executor.run(async (db) => {
      const row = await selectTenantBySlug(db, slug);
      return toRecord(row);
    });
  }

  async listActiveTenants(): Promise<TenantRecord[]> {
    return this.executor.run(async (db) => {
      const rows = await listActiveTenants(db);
      return rows.map((r) => toRecord(r)!);
    });
  }
}

function toRecord(
  row:
    | {
        id: string;
        slug: string;
        name: string;
        status: string;
        isolationTier: string;
        dbClusterKey: string;
      }
    | undefined,
): TenantRecord | undefined {
  // Brand at the trust boundary — the package layer is string-typed.
  return row === undefined ? undefined : { ...row, id: row.id as TenantId };
}
