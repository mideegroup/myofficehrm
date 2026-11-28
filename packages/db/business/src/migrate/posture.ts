import type pg from "pg";

/**
 * Live-DB posture introspection — the ONE copy of the catalog/RLS/ACL
 * queries both posture consumers share (`coverage.ts` build-gate
 * assertions + `drift.ts` nightly-audit diff). It stays inside
 * `src/migrate/` — deliberately NOT exported through the package's
 * index barrel: the api's runtime env never carries MIGRATION_* creds
 * (adr/0007 cond 3), so an api-importable posture inspector would be a
 * tool that cannot run anywhere legal. The migrate CLI is the seam
 * ops/schedulers invoke (P1-T11 owns the schedule + alerting sink).
 *
 * Everything here is a READ over system catalogs the checked role can
 * always see — pg_class/pg_policy/pg_roles/acl are visible to any
 * login; the callers pick the connection (coverage + drift use the
 * app_migration owner URL for a stable read- everything view).
 */

export interface TablePosture {
  schema: "catalog" | "business";
  table: string;
  /** 'r' ordinary table; 'p' partitioned parent (policies its children inherit). */
  relkind: string;
  /** Table owner role — bootstrap owns everything as app_migration. */
  owner: string;
  rls: boolean;
  force: boolean;
}

export interface PolicyPosture {
  schema: string;
  table: string;
  name: string;
  /** polcmd: '*' = FOR ALL, 'r' SELECT, 'a' INSERT, 'w' UPDATE, 'd' DELETE. */
  command: string;
  permissive: boolean;
  /** polroles = {0} — the policy binds PUBLIC (covers every role). */
  public: boolean;
  usingExpr: string;
  checkExpr: string;
}

export interface RolePosture {
  name: string;
  super: boolean;
  bypassRls: boolean;
}

/** A non-owner table grant — the meaningful grant-drift surface. */
export interface GrantPosture {
  schema: string;
  table: string;
  /** 'PUBLIC' when the grantee oid is 0 (not a named role). */
  grantee: string;
  privilege: string;
  grantable: boolean;
}

/**
 * A non-owner COLUMN grant — `pg_attribute.attacl`, the surface relacl
 * cannot see (review 2026-11-28 S2): `GRANT UPDATE (col)` rewrites a
 * protected column while every table-level check stays green. The two
 * legitimate grants (`lifecycle_events.applied_at`,
 * `compensation_records.effective_to`) are enumerated in
 * policy-coverage.json; anything else on a protected column is drift.
 */
export interface ColumnGrantPosture {
  schema: string;
  table: string;
  column: string;
  /** 'PUBLIC' when the grantee oid is 0 (not a named role). */
  grantee: string;
  privilege: string;
  grantable: boolean;
}

export interface Posture {
  tables: TablePosture[];
  policies: PolicyPosture[];
  roles: RolePosture[];
  grants: GrantPosture[];
  columnGrants: ColumnGrantPosture[];
}

/**
 * The canonical tenant-isolation predicate — exactly the form
 * `pg_get_expr` deparses from the shipped migrations' policies
 * (PostgreSQL 18): the migrations write
 *   tenant_id = nullif(current_setting('app.current_tenant_id', true), '')::uuid
 * (the SARGABLE form — the GUC is cast, never the column, so the
 * `(tenant_id, …)` index leading stays intact) and the deparsed literal
 * uppercases NULLIF + adds explicit `::text` casts.
 *
 * The check is EQUALITY of the deparsed expression, never identifier
 * presence (adr/0007 cond 1): `tenant_id = '…'::uuid`, a missing
 * `nullif(…, '')` fail-closed guard, or a wrong equality still names
 * `tenant_id` + `app.current_tenant_id` — and must FAIL.
 */
export const CANONICAL_TENANT_PREDICATE =
  "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";

/**
 * Whitespace-insensitive equality against CANONICAL_TENANT_PREDICATE —
 * `pg_get_expr` output is whitespace-stable, but normalizing keeps the
 * compare honest if a Postgres version ever pads differently. Shared by
 * the coverage gate and the drift audit so both assert one canonical
 * form.
 */
export function matchesTenantPredicate(expr: string): boolean {
  return (
    expr.replace(/\s+/g, "") === CANONICAL_TENANT_PREDICATE.replace(/\s+/g, "")
  );
}

/** Any queryable — the CLI passes the migration-role Client; the P2-T9
 *  consistency-check consumer passes the app_runtime pool (the posture
 *  catalogs are world-readable, so the same inspector is legal under
 *  the runtime role — the earlier owner-only premise was about
 *  connection-string secrecy, not query privileges). */
export type PostureQueryable = Pick<pg.Client, "query">;

export async function inspectPosture(
  client: PostureQueryable,
): Promise<Posture> {
  // Sequential — a pg.Client serializes concurrent submits internally
  // (pg@8 deprecation); these are four cheap catalog reads.
  const tables = await client.query<{
    schema: "catalog" | "business";
    table: string;
    relkind: string;
    owner: string;
    rls: boolean;
    force: boolean;
  }>(
    `SELECT n.nspname AS schema, c.relname AS table,
            c.relkind, pg_get_userbyid(c.relowner) AS owner,
            c.relrowsecurity AS rls, c.relforcerowsecurity AS force
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('catalog', 'business') AND c.relkind IN ('r', 'p')
      ORDER BY n.nspname, c.relname`,
  );
  // Policy structure, not just expression text: command char,
  // PUBLIC binding, permissive, and both deparsed expressions — the
  // consumers compare each against CANONICAL_TENANT_PREDICATE.
  const policies = await client.query<{
    schema: string;
    table: string;
    name: string;
    command: string;
    permissive: boolean;
    public: boolean;
    usingExpr: string;
    checkExpr: string;
  }>(
    `SELECT n.nspname AS schema, c.relname AS table, p.polname AS name,
            p.polcmd AS command, p.polpermissive AS permissive,
            (p.polroles = '{0}'::oid[]) AS public,
            coalesce(pg_get_expr(p.polqual, p.polrelid), '') AS "usingExpr",
            coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') AS "checkExpr"
       FROM pg_policy p
       JOIN pg_class c ON c.oid = p.polrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname IN ('business', 'catalog')
      ORDER BY n.nspname, c.relname, p.polname`,
  );
  const roles = await client.query<{
    name: string;
    super: boolean;
    bypassRls: boolean;
  }>(
    `SELECT rolname AS name, rolsuper AS super, rolbypassrls AS "bypassRls"
       FROM pg_roles
      WHERE rolname IN ('app_migration', 'app_runtime')
      ORDER BY rolname`,
  );
  // aclexplode skips NULL relacls (owner-default); grantee <> relowner
  // keeps only grants TO others — the manual-grant drift surface.
  // Grantee oid 0 is PUBLIC — not a pg_roles row, so the LEFT JOIN
  // + coalesce names it. relkind 'p' included: a partitioned parent is
  // itself grantable, and the gate must see it rather than silently
  // skip the relation its children inherit policies from.
  const grants = await client.query<{
    schema: string;
    table: string;
    grantee: string;
    privilege: string;
    grantable: boolean;
  }>(
    `SELECT n.nspname AS schema, c.relname AS table,
            coalesce(g.rolname, 'PUBLIC') AS grantee,
            a.privilege_type AS privilege, a.is_grantable AS grantable
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       CROSS JOIN LATERAL aclexplode(c.relacl) a
       LEFT JOIN pg_roles g ON g.oid = a.grantee
      WHERE n.nspname IN ('catalog', 'business') AND c.relkind IN ('r', 'p')
        AND a.grantee <> c.relowner
      ORDER BY n.nspname, c.relname, grantee, privilege`,
  );
  // Column privileges live on pg_attribute.attacl — a separate ACL a
  // relacl read NEVER sees (review 2026-11-28 S2: an injected
  // `GRANT UPDATE (new_values, hash, prev_hash)` on the audit chain
  // passed both gates while has_column_privilege confirmed the write).
  // Same conventions as the table read: attnum > 0 drops system
  // columns, attisdropped drops dead ones, aclexplode skips NULL
  // attacls, grantee <> relowner keeps only grants to others. The
  // runtime role sees pg_attribute the same way the owner does —
  // catalogs are world-readable.
  const columnGrants = await client.query<{
    schema: string;
    table: string;
    column: string;
    grantee: string;
    privilege: string;
    grantable: boolean;
  }>(
    `SELECT n.nspname AS schema, c.relname AS table,
            att.attname AS column,
            coalesce(g.rolname, 'PUBLIC') AS grantee,
            a.privilege_type AS privilege, a.is_grantable AS grantable
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_attribute att ON att.attrelid = c.oid
       CROSS JOIN LATERAL aclexplode(att.attacl) a
       LEFT JOIN pg_roles g ON g.oid = a.grantee
      WHERE n.nspname IN ('catalog', 'business') AND c.relkind IN ('r', 'p')
        AND att.attnum > 0 AND NOT att.attisdropped
        AND a.grantee <> c.relowner
      ORDER BY n.nspname, c.relname, att.attname, grantee, privilege`,
  );
  return {
    tables: tables.rows,
    policies: policies.rows,
    roles: roles.rows,
    grants: grants.rows,
    columnGrants: columnGrants.rows,
  };
}
