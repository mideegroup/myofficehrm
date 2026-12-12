import { Inject, Injectable } from "@nestjs/common";

import {
  acquireCompensationLock,
  closeCompensationWindow,
  deleteBankAccount,
  deleteTaxIdentifier,
  demotePrimaryBankAccounts,
  findBankAccountById,
  findCompensationById,
  findCompensationSuperseder,
  findTaxIdentifierById,
  insertBankAccount,
  insertCompensationRecord,
  insertTaxIdentifier,
  listBankAccounts,
  listCompensationRecords,
  listTaxIdentifiers,
  updateBankAccount,
  updateTaxIdentifier,
  type BankAccountRow,
  type BusinessTx,
  type CompensationReason,
  type CompensationRecordRow,
  type PayFrequency,
  type TaxIdentifierRow,
  type TaxIdentifierType,
  type UpdateBankAccountPatch,
  type UpdateTaxIdentifierPatch,
} from "@myofficehrm/db-business";

import {
  TenantDekService,
  type EncryptedField,
} from "../crypto/tenant-dek.service.js";
import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the employee-core §2.3 sensitive trio (P2-T10) —
 * CompensationRecord, BankAccount, TaxIdentifier. Same shape as
 * `EmployeeRowsetRepository` (tx-parameterized methods; the service
 * composes through {@link withTx}); `hrm/` never touches
 * `@myofficehrm/db-business`.
 *
 * The encryption boundary (`03` §9, `07` §4): write methods take
 * PLAINTEXT for the §9-encrypted columns and seal them through
 * {@link TenantDekService} before anything reaches the row layer —
 * AAD binds {tenant, field}, so ciphertext is column-locked. Read
 * methods return the raw rows — `accountNumber`/`routingCode`/`value`
 * carry `dek1.` envelopes. Decrypting for display is the SERVICE's
 * call (one decrypt per projection); a repository that handed back
 * plaintext would be leak-by-default, so it never does.
 */
@Injectable()
export class SensitiveRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(TenantDekService) private readonly dek: TenantDekService,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** ONE tenant-scoped transaction — the service's unit of work. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  private async seal(
    field: EncryptedField,
    plaintext: string,
  ): Promise<string> {
    return this.dek.encryptField({
      tenantId: this.tenantId(),
      field,
      plaintext,
    });
  }

  // ── CompensationRecord (`compensation` group — never encrypted) ──

  /** Serializes window writes per employee — call before the
   *  overlap check-then-insert (the delegation precedent). */
  acquireCompensationLock(tx: BusinessTx, employeeId: string) {
    return acquireCompensationLock(tx, employeeId);
  }
  listCompensationRecords(tx: BusinessTx, employeeId: string) {
    return listCompensationRecords(tx, employeeId);
  }
  findCompensationById(tx: BusinessTx, id: string) {
    return findCompensationById(tx, id);
  }
  /** The correction row that supersedes `id` (at most one). */
  findCompensationSuperseder(tx: BusinessTx, id: string) {
    return findCompensationSuperseder(tx, id);
  }
  closeCompensationWindow(
    tx: BusinessTx,
    id: string,
    effectiveTo: string,
    actorId?: string,
  ) {
    return closeCompensationWindow(tx, id, effectiveTo, actorId);
  }
  insertCompensation(
    tx: BusinessTx,
    input: {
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
    },
  ) {
    return insertCompensationRecord(tx, this.tenantId(), input);
  }

  // ── BankAccount (`financial` group — account/routing encrypted) ──

  listBankAccounts(tx: BusinessTx, employeeId: string) {
    return listBankAccounts(tx, employeeId);
  }
  findBankAccountById(tx: BusinessTx, id: string, forUpdate = false) {
    return findBankAccountById(tx, id, forUpdate);
  }
  demotePrimaryBankAccounts(
    tx: BusinessTx,
    employeeId: string,
    actorId?: string,
  ) {
    return demotePrimaryBankAccounts(tx, employeeId, actorId);
  }
  /** Plaintext credentials in → ciphertext row out. */
  async insertBankAccount(
    tx: BusinessTx,
    input: {
      employeeId: string;
      accountHolder: string;
      accountNumber: string;
      routingCode?: string | null | undefined;
      bankName?: string | null | undefined;
      currencyCode?: string | null | undefined;
      isPrimary?: boolean | undefined;
      createdBy?: string | null | undefined;
    },
  ) {
    const accountNumber = await this.seal(
      "bank_accounts.account_number",
      input.accountNumber,
    );
    const routingCode =
      input.routingCode === undefined || input.routingCode === null
        ? null
        : await this.seal("bank_accounts.routing_code", input.routingCode);
    return insertBankAccount(tx, this.tenantId(), {
      ...input,
      accountNumber,
      // The masked-read projection (P2-T10) — display-class data
      // written alongside the envelope so the self axis never decrypts.
      accountNumberLast4: input.accountNumber.slice(-4),
      routingCode,
    });
  }
  /** Patch fields are plaintext where the §9 columns apply. */
  async updateBankAccount(
    tx: BusinessTx,
    id: string,
    patch: {
      accountHolder?: string | undefined;
      accountNumber?: string | undefined;
      routingCode?: string | null | undefined;
      bankName?: string | null | undefined;
      currencyCode?: string | null | undefined;
      isPrimary?: boolean | undefined;
      updatedBy?: string | null | undefined;
    },
  ) {
    const sealed: UpdateBankAccountPatch = {
      accountHolder: patch.accountHolder,
      bankName: patch.bankName,
      currencyCode: patch.currencyCode,
      isPrimary: patch.isPrimary,
      updatedBy: patch.updatedBy,
    };
    if (patch.accountNumber !== undefined) {
      sealed.accountNumber = await this.seal(
        "bank_accounts.account_number",
        patch.accountNumber,
      );
      sealed.accountNumberLast4 = patch.accountNumber.slice(-4);
    }
    if (patch.routingCode !== undefined) {
      sealed.routingCode =
        patch.routingCode === null
          ? null
          : await this.seal("bank_accounts.routing_code", patch.routingCode);
    }
    return updateBankAccount(tx, id, sealed);
  }
  deleteBankAccount(tx: BusinessTx, id: string) {
    return deleteBankAccount(tx, id);
  }

  // ── TaxIdentifier (`identity` group — value encrypted) ───────────

  listTaxIdentifiers(tx: BusinessTx, employeeId: string) {
    return listTaxIdentifiers(tx, employeeId);
  }
  findTaxIdentifierById(tx: BusinessTx, id: string, forUpdate = false) {
    return findTaxIdentifierById(tx, id, forUpdate);
  }
  async insertTaxIdentifier(
    tx: BusinessTx,
    input: {
      employeeId: string;
      country: string;
      type: TaxIdentifierType;
      value: string;
      expiryDate?: string | null | undefined;
      createdBy?: string | null | undefined;
    },
  ) {
    const value = await this.seal("tax_identifiers.value", input.value);
    return insertTaxIdentifier(tx, this.tenantId(), { ...input, value });
  }
  async updateTaxIdentifier(
    tx: BusinessTx,
    id: string,
    patch: {
      value?: string | undefined;
      expiryDate?: string | null | undefined;
      updatedBy?: string | null | undefined;
    },
  ) {
    const sealed: UpdateTaxIdentifierPatch = {
      expiryDate: patch.expiryDate,
      updatedBy: patch.updatedBy,
    };
    if (patch.value !== undefined) {
      sealed.value = await this.seal("tax_identifiers.value", patch.value);
    }
    return updateTaxIdentifier(tx, id, sealed);
  }
  deleteTaxIdentifier(tx: BusinessTx, id: string) {
    return deleteTaxIdentifier(tx, id);
  }
}

export {
  type BankAccountRow,
  type CompensationRecordRow,
  type TaxIdentifierRow,
};
