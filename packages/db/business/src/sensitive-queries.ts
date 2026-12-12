import { and, asc, eq, isNull, sql } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { bankAccounts, compensationRecords, taxIdentifiers } from "./schema.js";

/**
 * employee-core §2.3 — the sensitive trio (P2-T10): CompensationRecord
 * (`compensation` group), BankAccount (`financial`), TaxIdentifier
 * (`identity`). All CASCADE-parented to `employees` — §10's
 * valueless-child stance, their PII dies with the parent.
 *
 * The encrypted columns (`bank_accounts.account_number`,
 * `.routing_code`, `tax_identifiers.value`) are `dek1.` envelope
 * strings at this layer — encrypt/decrypt lives exclusively behind
 * `TenantDekService` at the repository boundary; nothing here ever
 * sees plaintext. `account_number_last4` is the recorded masked-read
 * projection (display-class, written alongside the ciphertext).
 *
 * Compensation windows are [from, to) half-open (the employments
 * convention), `effective_to` NULL = open-ended = the current row.
 * The service's window guard runs under {@link acquireCompensationLock}
 * — check-then-insert needs one ordering point per employee (the
 * delegation precedent); supersession (`supersedes_id`) is the
 * correction mechanic, closing `effective_to` the succession one.
 */

export type CompensationRecordRow = typeof compensationRecords.$inferSelect;
export type BankAccountRow = typeof bankAccounts.$inferSelect;
export type TaxIdentifierRow = typeof taxIdentifiers.$inferSelect;

export type CompensationReason = "hire" | "review" | "promotion" | "correction";
export type PayFrequency = "hourly" | "monthly" | "annual";
export type TaxIdentifierType =
  "nationalId" | "taxId" | "passport" | "workPermit";

// ── CompensationRecord ─────────────────────────────────────────────

/** Serializes window writes per employee — the no-overlap check-then-
 *  insert needs one ordering point (`pg_advisory_xact_lock`, the
 *  `acquireDelegationLock` discipline). */
export async function acquireCompensationLock(
  tx: BusinessTx,
  employeeId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(
          hashtext(${employeeId}),
          hashtext('compensation'))`,
  );
}

/** The full comp history for one employee — superseded rows included
 *  (the audit trail is the point); liveness is the service's algebra
 *  (`supersedes_id` pointers, not a column). */
export async function listCompensationRecords(
  tx: BusinessTx,
  employeeId: string,
): Promise<CompensationRecordRow[]> {
  return tx
    .select()
    .from(compensationRecords)
    .where(eq(compensationRecords.employeeId, employeeId))
    .orderBy(
      asc(compensationRecords.effectiveFrom),
      asc(compensationRecords.createdAt),
    );
}

export async function findCompensationById(
  tx: BusinessTx,
  id: string,
): Promise<CompensationRecordRow | undefined> {
  const rows = await tx
    .select()
    .from(compensationRecords)
    .where(eq(compensationRecords.id, id))
    .limit(1);
  return rows[0];
}

/** The row whose `supersedes_id` names `id` — the `supersededBy`
 *  derivation for a single-row read (there is at most one: a row is
 *  corrected once). */
export async function findCompensationSuperseder(
  tx: BusinessTx,
  id: string,
): Promise<CompensationRecordRow | undefined> {
  const rows = await tx
    .select()
    .from(compensationRecords)
    .where(eq(compensationRecords.supersedesId, id))
    .limit(1);
  return rows[0];
}

/** The recorded window-close seam (UPDATE(effective_to, rowversion)
 *  column grant): a succession write ends the open-ended predecessor at the
 *  successor's `effective_from`. The ONLY update this table takes. */
export async function closeCompensationWindow(
  tx: BusinessTx,
  id: string,
  effectiveTo: string,
  actorId?: string,
): Promise<void> {
  await tx
    .update(compensationRecords)
    .set({
      rowversion: sql`${compensationRecords.rowversion} + 1`,
      effectiveTo,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(compensationRecords.id, id),
        isNull(compensationRecords.effectiveTo),
      ),
    );
}

export interface InsertCompensationInput {
  id?: string | undefined;
  employeeId: string;
  effectiveFrom: string;
  effectiveTo?: string | null | undefined;
  amountMinor: bigint;
  currencyCode: string;
  payFrequency: PayFrequency;
  reason: CompensationReason;
  supersedesId?: string | null | undefined;
  actorId?: string | null | undefined;

  createdBy?: string | null | undefined;
}

export async function insertCompensationRecord(
  tx: BusinessTx,
  tenantId: string,
  input: InsertCompensationInput,
): Promise<CompensationRecordRow> {
  const rows = await tx
    .insert(compensationRecords)
    .values({ tenantId, ...input })
    .returning();
  return rows[0]!;
}

// ── BankAccount ────────────────────────────────────────────────────

export async function listBankAccounts(
  tx: BusinessTx,
  employeeId: string,
): Promise<BankAccountRow[]> {
  return tx
    .select()
    .from(bankAccounts)
    .where(eq(bankAccounts.employeeId, employeeId))
    .orderBy(asc(bankAccounts.createdAt), asc(bankAccounts.id));
}

export async function findBankAccountById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<BankAccountRow | undefined> {
  const q = tx
    .select()
    .from(bankAccounts)
    .where(eq(bankAccounts.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** §2.3's single-primary: promoting a row clears every other primary
 *  for the employee IN THE SAME TX (the partial unique is the race
 *  backstop — a loser surfaces 23505 → 409, never two primaries). */
export async function demotePrimaryBankAccounts(
  tx: BusinessTx,
  employeeId: string,
  actorId?: string,
): Promise<void> {
  await tx
    .update(bankAccounts)
    .set({
      rowversion: sql`${bankAccounts.rowversion} + 1`,
      isPrimary: false,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(bankAccounts.employeeId, employeeId),
        eq(bankAccounts.isPrimary, true),
      ),
    );
}

export interface InsertBankAccountInput {
  employeeId: string;
  accountHolder: string;
  /** `dek1.` ciphertext — the repository encrypts before this layer. */
  accountNumber: string;
  accountNumberLast4: string;
  /** `dek1.` ciphertext or NULL. */
  routingCode?: string | null | undefined;
  bankName?: string | null | undefined;
  currencyCode?: string | null | undefined;
  isPrimary?: boolean | undefined;

  createdBy?: string | null | undefined;
}

export async function insertBankAccount(
  tx: BusinessTx,
  tenantId: string,
  input: InsertBankAccountInput,
): Promise<BankAccountRow> {
  const rows = await tx
    .insert(bankAccounts)
    .values({ tenantId, ...input })
    .returning();
  return rows[0]!;
}

export interface UpdateBankAccountPatch {
  accountHolder?: string | undefined;
  /** `dek1.` ciphertext — set only when the credential rotates. */
  accountNumber?: string | undefined;
  accountNumberLast4?: string | undefined;
  routingCode?: string | null | undefined;
  bankName?: string | null | undefined;
  currencyCode?: string | null | undefined;
  isPrimary?: boolean | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateBankAccount(
  tx: BusinessTx,
  id: string,
  patch: UpdateBankAccountPatch,
): Promise<BankAccountRow | undefined> {
  const rows = await tx
    .update(bankAccounts)
    .set({
      ...patch,
      rowversion: sql`${bankAccounts.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(bankAccounts.id, id))
    .returning();
  return rows[0];
}

export async function deleteBankAccount(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(bankAccounts)
    .where(eq(bankAccounts.id, id))
    .returning({ id: bankAccounts.id });
  return rows.length > 0;
}

// ── TaxIdentifier ──────────────────────────────────────────────────

export async function listTaxIdentifiers(
  tx: BusinessTx,
  employeeId: string,
): Promise<TaxIdentifierRow[]> {
  return tx
    .select()
    .from(taxIdentifiers)
    .where(eq(taxIdentifiers.employeeId, employeeId))
    .orderBy(
      asc(taxIdentifiers.country),
      asc(taxIdentifiers.type),
      asc(taxIdentifiers.id),
    );
}

export async function findTaxIdentifierById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<TaxIdentifierRow | undefined> {
  const q = tx
    .select()
    .from(taxIdentifiers)
    .where(eq(taxIdentifiers.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export interface InsertTaxIdentifierInput {
  employeeId: string;
  country: string;
  type: TaxIdentifierType;
  /** `dek1.` ciphertext — the repository encrypts before this layer. */
  value: string;
  expiryDate?: string | null | undefined;

  createdBy?: string | null | undefined;
}

export async function insertTaxIdentifier(
  tx: BusinessTx,
  tenantId: string,
  input: InsertTaxIdentifierInput,
): Promise<TaxIdentifierRow> {
  const rows = await tx
    .insert(taxIdentifiers)
    .values({ tenantId, ...input })
    .returning();
  return rows[0]!;
}

export interface UpdateTaxIdentifierPatch {
  /** `dek1.` ciphertext — set only when the identifier value rotates. */
  value?: string | undefined;
  expiryDate?: string | null | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateTaxIdentifier(
  tx: BusinessTx,
  id: string,
  patch: UpdateTaxIdentifierPatch,
): Promise<TaxIdentifierRow | undefined> {
  const rows = await tx
    .update(taxIdentifiers)
    .set({
      ...patch,
      rowversion: sql`${taxIdentifiers.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(taxIdentifiers.id, id))
    .returning();
  return rows[0];
}

export async function deleteTaxIdentifier(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(taxIdentifiers)
    .where(eq(taxIdentifiers.id, id))
    .returning({ id: taxIdentifiers.id });
  return rows.length > 0;
}
