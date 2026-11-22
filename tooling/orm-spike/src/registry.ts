import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { PrismaPg } from "@prisma/adapter-pg";

import { tenantUrl } from "./config.js";
import * as ds from "./drizzle-schema.js";
import { PrismaClient } from "./generated/prisma/client.js";

/**
 * Tenant-client registry — the Phase-1 shape mirrored thinly (spec 02 §4,
 * roadmap §5): one client per tenant DB behind an LRU map, repositories
 * receiving the resolved client — never resolving tenancy themselves.
 *
 * Both candidates implement the SAME TenantClient surface so every
 * benchmark exercises identical repository semantics.
 */

export interface EmployeeDirectoryRow {
  id: string;
  tenantId: string;
  firstName: string;
  lastName: string;
  email: string;
  departmentName: string | null;
}

export interface EmployeeRepository {
  /**
   * Field-group permission check, then employee↔department listing.
   * Returns [] when the role has no can_read grant on the field group.
   */
  listWithFieldGroup(
    role: string,
    fieldGroup: string,
  ): Promise<EmployeeDirectoryRow[]>;
}

export interface RawQueryable {
  exec(sql: string, params?: unknown[]): Promise<number>;
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]>;
}

export interface TenantClient extends RawQueryable {
  readonly dbName: string;
  readonly employees: EmployeeRepository;
  /**
   * In-flight query counter — instrumented identically on both
   * candidates so the pool-exhaustion suite can observe queueing.
   */
  readonly inflight: { current: number; max: number };
  withTransaction<T>(fn: (q: RawQueryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** LRU eviction: oldest client is closed and dropped past maxClients. */
export class TenantRegistry {
  private readonly clients = new Map<string, TenantClient>();

  constructor(
    private readonly factory: (dbName: string) => Promise<TenantClient>,
    private readonly maxClients = Number.POSITIVE_INFINITY,
  ) {}

  get size(): number {
    return this.clients.size;
  }

  async getClient(dbName: string): Promise<TenantClient> {
    const hit = this.clients.get(dbName);
    if (hit) {
      this.clients.delete(dbName);
      this.clients.set(dbName, hit);
      return hit;
    }
    while (this.clients.size >= this.maxClients) {
      const oldest = this.clients.keys().next().value;
      if (oldest === undefined) break;
      const evicted = this.clients.get(oldest);
      this.clients.delete(oldest);
      if (evicted) await evicted.close();
    }
    const client = await this.factory(dbName);
    this.clients.set(dbName, client);
    return client;
  }

  async closeAll(): Promise<void> {
    const all = [...this.clients.values()];
    this.clients.clear();
    await Promise.all(all.map((c) => c.close()));
  }
}

// ── shared instrumented query wrapper ─────────────────────────────────

class Tracked {
  readonly inflight = { current: 0, max: 0 };
  async run<T>(fn: () => Promise<T>): Promise<T> {
    this.inflight.current++;
    if (this.inflight.current > this.inflight.max) {
      this.inflight.max = this.inflight.current;
    }
    try {
      return await fn();
    } finally {
      this.inflight.current--;
    }
  }
}

// ── Drizzle: pg.Pool + drizzle per tenant ─────────────────────────────

export interface PoolLike {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
}

export class DrizzleTenantClient implements TenantClient {
  readonly employees: EmployeeRepository;
  readonly pool: pg.Pool;
  private readonly db;
  private readonly tracked = new Tracked();

  constructor(
    readonly dbName: string,
    poolMax = 10,
  ) {
    this.pool = new pg.Pool({
      connectionString: tenantUrl(dbName),
      max: poolMax,
      application_name: `orm-spike-drizzle`,
    });
    this.db = drizzle(this.pool, { schema: ds });
    this.employees = new DrizzleEmployeeRepository(this.db, this.tracked);
  }

  get inflight() {
    return this.tracked.inflight;
  }

  poolStats(): PoolLike {
    return {
      totalCount: this.pool.totalCount,
      idleCount: this.pool.idleCount,
      waitingCount: this.pool.waitingCount,
    };
  }

  async exec(sql: string, params?: unknown[]): Promise<number> {
    const r = await this.tracked.run(() => this.pool.query(sql, params));
    return r.rowCount ?? 0;
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]> {
    const r = await this.tracked.run(() => this.pool.query(sql, params));
    return r.rows as T[];
  }

  async withTransaction<T>(fn: (q: RawQueryable) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const tracked = this.tracked;
      const q: RawQueryable = {
        async exec(sql: string, params?: unknown[]) {
          const r = await tracked.run(() => client.query(sql, params));
          return r.rowCount ?? 0;
        },
        async query<T2 = Record<string, unknown>>(
          sql: string,
          params?: unknown[],
        ) {
          const r = await tracked.run(() => client.query(sql, params));
          return r.rows as T2[];
        },
      };
      const out = await fn(q);
      await client.query("COMMIT");
      return out;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.pool.end();
  }
}

class DrizzleEmployeeRepository implements EmployeeRepository {
  constructor(
    private readonly db: ReturnType<typeof drizzle>,
    private readonly tracked: Tracked,
  ) {}

  async listWithFieldGroup(
    role: string,
    fieldGroup: string,
  ): Promise<EmployeeDirectoryRow[]> {
    const grants = await this.tracked.run(() =>
      this.db
        .select({ canRead: ds.fieldGroupGrants.canRead })
        .from(ds.fieldGroupGrants)
        .where(
          and(
            eq(ds.fieldGroupGrants.roleName, role),
            eq(ds.fieldGroupGrants.fieldGroup, fieldGroup),
          ),
        )
        .limit(1),
    );
    if (!grants[0]?.canRead) return [];

    const rows = await this.tracked.run(() =>
      this.db
        .select({
          id: ds.employees.id,
          tenantId: ds.employees.tenantId,
          firstName: ds.employees.firstName,
          lastName: ds.employees.lastName,
          email: ds.employees.email,
          departmentName: ds.departments.name,
        })
        .from(ds.employees)
        .leftJoin(
          ds.departments,
          eq(ds.employees.departmentId, ds.departments.id),
        )
        .orderBy(ds.employees.id)
        .limit(50),
    );
    return rows;
  }
}

// ── Prisma: PrismaClient (+ PrismaPg adapter) per tenant ─────────────

export class PrismaTenantClient implements TenantClient {
  readonly employees: EmployeeRepository;
  private readonly client: PrismaClient;
  private readonly adapter: PrismaPg;
  private readonly tracked = new Tracked();

  constructor(
    readonly dbName: string,
    poolMax = 10,
  ) {
    this.adapter = new PrismaPg({
      connectionString: tenantUrl(dbName),
      max: poolMax,
      application_name: "orm-spike-prisma",
    });
    this.client = new PrismaClient({ adapter: this.adapter });
    this.employees = new PrismaEmployeeRepository(this.client, this.tracked);
  }

  get inflight() {
    return this.tracked.inflight;
  }

  async exec(sql: string, params?: unknown[]): Promise<number> {
    return this.tracked.run(() =>
      this.client.$executeRawUnsafe(sql, ...(params ?? [])),
    );
  }

  async query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]> {
    return this.tracked.run(
      () => this.client.$queryRawUnsafe(sql, ...(params ?? [])) as Promise<T[]>,
    );
  }

  async withTransaction<T>(fn: (q: RawQueryable) => Promise<T>): Promise<T> {
    return this.client.$transaction(async (tx) => {
      const tracked = this.tracked;
      const q: RawQueryable = {
        exec: (sql, params) =>
          tracked.run(() => tx.$executeRawUnsafe(sql, ...(params ?? []))),
        query: <T2 = Record<string, unknown>>(
          sql: string,
          params?: unknown[],
        ) =>
          tracked.run(
            () => tx.$queryRawUnsafe(sql, ...(params ?? [])) as Promise<T2[]>,
          ),
      };
      return fn(q);
    });
  }

  async close(): Promise<void> {
    await this.client.$disconnect();
  }
}

class PrismaEmployeeRepository implements EmployeeRepository {
  constructor(
    private readonly client: PrismaClient,
    private readonly tracked: Tracked,
  ) {}

  async listWithFieldGroup(
    role: string,
    fieldGroup: string,
  ): Promise<EmployeeDirectoryRow[]> {
    const grant = await this.tracked.run(() =>
      this.client.fieldGroupGrant.findFirst({
        where: { roleName: role, fieldGroup },
        select: { canRead: true },
      }),
    );
    if (!grant?.canRead) return [];

    const rows = await this.tracked.run(() =>
      this.client.employee.findMany({
        include: { department: true },
        orderBy: { id: "asc" },
        take: 50,
      }),
    );
    return rows.map((r) => ({
      id: r.id,
      tenantId: r.tenantId,
      firstName: r.firstName,
      lastName: r.lastName,
      email: r.email,
      departmentName: r.department?.name ?? null,
    }));
  }
}

// ── factories ─────────────────────────────────────────────────────────

export type Candidate = "drizzle" | "prisma";

export function makeRegistry(
  candidate: Candidate,
  opts: { poolMax?: number; maxClients?: number } = {},
): TenantRegistry {
  const poolMax = opts.poolMax ?? 10;
  const factory =
    candidate === "drizzle"
      ? (db: string) => Promise.resolve(new DrizzleTenantClient(db, poolMax))
      : (db: string) => Promise.resolve(new PrismaTenantClient(db, poolMax));
  return new TenantRegistry(factory, opts.maxClients);
}
