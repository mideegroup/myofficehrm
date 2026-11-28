import { asc, eq } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { leaveTypes } from "./schema.js";

/**
 * leave.md §2 LeaveType (P3-T1) — the tenant's leave catalog. The P3-T1
 * surface is deliberately narrow: the provisioning seed's ensure pass
 * (§2.1 starter types) + the lookups it composes. The write/service
 * surface lands with P3-T2+.
 *
 * The catalog's key difference from `employee-catalog-queries.ts`: the
 * `(tenant_id, code_normalized)` unique is FOREVER, not live-partial
 * (§2.1/§10 — an archived type still reserves its code). So the ensure
 * pass targets the code across ALL visibility states: a tenant that
 * archived a starter type keeps it archived — re-seed returns the
 * archived row, never resurrects it (unlike the qualification-type
 * live-namespace semantics where archive releases the name).
 */

export type LeaveTypeRow = typeof leaveTypes.$inferSelect;

/** §7.1's subject-registry vocabulary — `workflow_instances.
 *  subject_type` for a leave_request-bound instance. Shared between
 *  the mint (P3-T5's write paths) and the erasure collector: a writer
 *  using any other literal produces instances erasure never finds. */
export const SUBJECT_TYPE_LEAVE_REQUEST = "leaveRequest" as const;
/** §7.1's `type` vocabulary (dotted) — deliberately DISTINCT from the
 *  camelCase subject registry above; the two read alike and are easy
 *  to confuse at write time. */
export const WORKFLOW_TYPE_LEAVE_REQUEST = "leave.request" as const;

/** The generated column's normalization rule, mirrored for WHERE
 *  clauses: `upper(btrim(code))` — uppercase after whitespace trim. */
export function normalizeLeaveTypeCode(code: string): string {
  return code.trim().toUpperCase();
}

/** Catalog list — all visibility states; callers partition
 *  live/archived themselves (the forever-code unique means state is
 *  the only partition, never namespace). */
export async function listLeaveTypes(tx: BusinessTx): Promise<LeaveTypeRow[]> {
  return tx.select().from(leaveTypes).orderBy(asc(leaveTypes.codeNormalized));
}

export async function findLeaveTypeById(
  tx: BusinessTx,
  id: string,
): Promise<LeaveTypeRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveTypes)
    .where(eq(leaveTypes.id, id))
    .limit(1);
  return rows[0];
}

/** All-states lookup by the forever-reserved normalized code — the
 *  ensure pass's converge leg: an ARCHIVED (or purged) starter type
 *  still owns its code, so the lookup sees every lifecycle state. */
export async function findLeaveTypeByCodeNormalized(
  tx: BusinessTx,
  codeNormalized: string,
): Promise<LeaveTypeRow | undefined> {
  const rows = await tx
    .select()
    .from(leaveTypes)
    .where(eq(leaveTypes.codeNormalized, codeNormalized))
    .limit(1);
  return rows[0];
}

export interface InsertLeaveTypeInput {
  code: string;
  name: string;
  paid?: boolean | undefined;
  color?: string | null | undefined;
  requiresAttachment?: boolean | undefined;
  allowHalfDay?: boolean | undefined;
  allowNegativeBalance?: boolean | undefined;
  unit?: string | undefined;
  createdBy?: string | null | undefined;
}

export async function insertLeaveType(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLeaveTypeInput,
): Promise<LeaveTypeRow> {
  const inserted = await tx
    .insert(leaveTypes)
    .values({
      tenantId,
      code: input.code,
      name: input.name,
      paid: input.paid ?? true,
      color: input.color ?? null,
      requiresAttachment: input.requiresAttachment ?? false,
      allowHalfDay: input.allowHalfDay ?? false,
      allowNegativeBalance: input.allowNegativeBalance ?? false,
      unit: input.unit ?? "day",
      createdBy: input.createdBy ?? null,
    })
    // The code unique is full (NOT partial) — no `where` clause: an
    // archived/purged row still holds the code.
    .onConflictDoNothing({
      target: [leaveTypes.tenantId, leaveTypes.codeNormalized],
    })
    .returning();
  if (inserted[0] !== undefined) return inserted[0];
  const existing = await findLeaveTypeByCodeNormalized(
    tx,
    normalizeLeaveTypeCode(input.code),
  );
  if (existing === undefined) {
    throw new Error("insertLeaveType: conflict row not found after insert");
  }
  return existing;
}

/** Idempotent ensure for the provisioning seed — the §2.1 starter set
 *  converges on the forever-code unique: an archived starter type stays
 *  archived (its code is still held), never resurrected. */
export async function ensureLeaveType(
  tx: BusinessTx,
  tenantId: string,
  input: InsertLeaveTypeInput,
): Promise<LeaveTypeRow> {
  return insertLeaveType(tx, tenantId, input);
}

/** Purge the context tenant's leave types — fixture/retention cleanup
 *  (the `deleteTenantSettings` shape: the pinned tenant context scopes
 *  the delete). */
export async function deleteLeaveTypes(tx: BusinessTx): Promise<void> {
  await tx.delete(leaveTypes);
}
