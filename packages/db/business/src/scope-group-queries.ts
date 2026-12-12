import { and, asc, count, eq, isNull, sql } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { scopeGroupMembers, scopeGroups, userRoles } from "./schema.js";

/**
 * employee-core §8 / `03` §3 — the named, reusable scope collection
 * (P2-T8 scope-groups extension): a `user_roles` binding may carry
 * `scope_group_id` → this group's member bounds instead of repeating
 * single-valued `scope_department_id`/`scope_location_id` bounds per
 * row. Assign once, maintain centrally — adding office #21 to the
 * group widens every grant bound to it with ZERO user_roles writes.
 *
 *   • Membership resolves LIVE — `listScopeGroupMemberBounds` feeds
 *     the resolver per-request; nothing materializes a flat employee
 *     list at write time (org changes propagate). The feed is gated
 *     on the group row being live+active — `active=false` suspends a
 *     bound group's reach (empty expansion → narrow, never widen).
 *   • Member = NODE-ONLY: a `department_id` member bounds the group's
 *     set to that department's DIRECT membership (recorded ruling —
 *     subtree groups are a deferral, not a flag).
 *   • §10 reference profile on `scope_groups`; `scope_group_members`
 *     is bound-only (no lifecycle columns — member rows live/die with
 *     the group).
 *   • `name_normalized` is the catalog-pattern search key —
 *     `UNIQUE (tenant_id, name_normalized) WHERE deleted_at IS NULL`,
 *     mirrored app-side by `normalizeCatalogName`.
 */

export type ScopeGroupRow = typeof scopeGroups.$inferSelect;
export type ScopeGroupMemberRow = typeof scopeGroupMembers.$inferSelect;

// ── Scope groups ────────────────────────────────────────────────────

/** Admin browse — all states; callers partition live/archived/purged
 *  (same convention as `listSkills`). */
export async function listScopeGroups(
  tx: BusinessTx,
): Promise<ScopeGroupRow[]> {
  return tx.select().from(scopeGroups).orderBy(asc(scopeGroups.nameNormalized));
}

export async function findScopeGroupById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<ScopeGroupRow | undefined> {
  const q = tx
    .select()
    .from(scopeGroups)
    .where(eq(scopeGroups.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** Exact live match — create-time dedupe + the normalized unique's
 *  friendly 409. */
export async function findLiveScopeGroupByNormalized(
  tx: BusinessTx,
  nameNormalized: string,
): Promise<ScopeGroupRow | undefined> {
  const rows = await tx
    .select()
    .from(scopeGroups)
    .where(
      and(
        eq(scopeGroups.nameNormalized, nameNormalized),
        isNull(scopeGroups.deletedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface InsertScopeGroupInput {
  name: string;
  description?: string | null | undefined;
  createdBy?: string | null | undefined;
}

/**
 * Strict insert — no upsert: a live same-name row fires the partial
 * unique (`23505`), which the service translates into the domain 409.
 * (Admin create ≠ catalog reuse-on-write — a group name is curated
 * vocabulary, never silently shared.)
 */
export async function insertScopeGroup(
  tx: BusinessTx,
  tenantId: string,
  input: InsertScopeGroupInput,
): Promise<ScopeGroupRow> {
  const rows = await tx
    .insert(scopeGroups)
    .values({
      tenantId,
      name: input.name,
      description: input.description ?? null,
      createdBy: input.createdBy ?? null,
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("scope_groups insert returned no row");
  return row;
}

export interface UpdateScopeGroupPatch {
  name?: string | undefined;
  description?: string | null | undefined;
  active?: boolean | undefined;
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
}

export async function updateScopeGroup(
  tx: BusinessTx,
  id: string,
  patch: UpdateScopeGroupPatch,
): Promise<ScopeGroupRow | undefined> {
  const rows = await tx
    .update(scopeGroups)
    .set({
      ...patch,
      rowversion: sql`${scopeGroups.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(scopeGroups.id, id))
    .returning();
  return rows[0];
}

/** Physical delete — the §10 hard-delete path (the lifecycle engine
 *  gates zero references first; RESTRICT backstops). */
export async function deleteScopeGroup(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(scopeGroups).where(eq(scopeGroups.id, id));
}

// ── Members ─────────────────────────────────────────────────────────

/** The group's bound list — the resolver's live expansion input. Each
 *  row carries exactly one bound (CHECK: department XOR location). */
/** The resolver's expansion feed — member bounds ONLY while the group
 *  is live+active. `active=false` is the suspend lever (archive can't
 *  fire under `user_roles` bindings): a deactivated group expands to
 *  ZERO bounds — the bound still pushes into the grant's intersect as
 *  an empty set, so suspension narrows every bound grant to nobody,
 *  never widens it. `deleted_at` is unreachable for bound groups
 *  today (the archive gate) — cheap insurance for future paths. */
export async function listScopeGroupMemberBounds(
  tx: BusinessTx,
  scopeGroupId: string,
): Promise<{ departmentId: string | null; locationId: string | null }[]> {
  return tx
    .select({
      departmentId: scopeGroupMembers.departmentId,
      locationId: scopeGroupMembers.locationId,
    })
    .from(scopeGroupMembers)
    .innerJoin(
      scopeGroups,
      and(
        eq(scopeGroupMembers.tenantId, scopeGroups.tenantId),
        eq(scopeGroupMembers.scopeGroupId, scopeGroups.id),
      ),
    )
    .where(
      and(
        eq(scopeGroupMembers.scopeGroupId, scopeGroupId),
        eq(scopeGroups.active, true),
        isNull(scopeGroups.deletedAt),
      ),
    );
}

/** Admin list — full rows with the bound columns. */
export async function listScopeGroupMembers(
  tx: BusinessTx,
  scopeGroupId: string,
): Promise<ScopeGroupMemberRow[]> {
  return tx
    .select()
    .from(scopeGroupMembers)
    .where(eq(scopeGroupMembers.scopeGroupId, scopeGroupId))
    .orderBy(asc(scopeGroupMembers.createdAt), asc(scopeGroupMembers.id));
}

export interface InsertScopeGroupMemberInput {
  scopeGroupId: string;
  departmentId?: string | undefined;
  locationId?: string | undefined;

  createdBy?: string | null | undefined;
}

/** Exactly one bound per row — enforced at the CHECK and at the
 *  partial uniques; `ON CONFLICT DO NOTHING` makes a duplicate add
 *  return the existing member row. */
export async function insertScopeGroupMember(
  tx: BusinessTx,
  tenantId: string,
  input: InsertScopeGroupMemberInput,
): Promise<ScopeGroupMemberRow> {
  const inserted = await tx
    .insert(scopeGroupMembers)
    .values({
      tenantId,
      scopeGroupId: input.scopeGroupId,
      departmentId: input.departmentId ?? null,
      locationId: input.locationId ?? null,
      createdBy: input.createdBy ?? null,
    })
    .onConflictDoNothing()
    .returning();
  if (inserted[0] !== undefined) return inserted[0];
  const existing = await tx
    .select()
    .from(scopeGroupMembers)
    .where(
      and(
        eq(scopeGroupMembers.scopeGroupId, input.scopeGroupId),
        input.departmentId === undefined
          ? eq(scopeGroupMembers.locationId, input.locationId!)
          : eq(scopeGroupMembers.departmentId, input.departmentId),
      ),
    )
    .limit(1);
  if (existing[0] === undefined) {
    throw new Error("scope_group_members insert returned no row");
  }
  return existing[0];
}

export async function findScopeGroupMemberById(
  tx: BusinessTx,
  id: string,
): Promise<ScopeGroupMemberRow | undefined> {
  const rows = await tx
    .select()
    .from(scopeGroupMembers)
    .where(eq(scopeGroupMembers.id, id))
    .limit(1);
  return rows[0];
}

export async function deleteScopeGroupMember(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(scopeGroupMembers)
    .where(eq(scopeGroupMembers.id, id))
    .returning({ id: scopeGroupMembers.id });
  return rows.length > 0;
}

// ── Inbound-reference counts (the §10 gates) ────────────────────────

/** user_roles bindings on this group — blocks ARCHIVE (a live grant
 *  still resolves through the group) and hard-delete. */
export async function countUserRolesScopedToScopeGroup(
  tx: BusinessTx,
  scopeGroupId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(userRoles)
    .where(eq(userRoles.scopeGroupId, scopeGroupId));
  return rows[0]?.n ?? 0;
}

/** The group's member rows — block hard-delete only (members are the
 *  group's own content; archiving the group retains them). */
export async function countScopeGroupMembers(
  tx: BusinessTx,
  scopeGroupId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(scopeGroupMembers)
    .where(eq(scopeGroupMembers.scopeGroupId, scopeGroupId));
  return rows[0]?.n ?? 0;
}

/** Org-side inbound counts — a referenced org node's `references:`
 *  gate counts group bounds exactly like `user_roles` scope bounds. */
export async function countScopeGroupMembersByDepartment(
  tx: BusinessTx,
  departmentId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(scopeGroupMembers)
    .where(eq(scopeGroupMembers.departmentId, departmentId));
  return rows[0]?.n ?? 0;
}

export async function countScopeGroupMembersByLocation(
  tx: BusinessTx,
  locationId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(scopeGroupMembers)
    .where(eq(scopeGroupMembers.locationId, locationId));
  return rows[0]?.n ?? 0;
}
