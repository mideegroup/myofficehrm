import { Inject, Injectable } from "@nestjs/common";

import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import { AuditWriter } from "../../shared/audit/audit-writer.js";
import { REDACTED } from "../../shared/audit/redact.js";
import {
  permissionDenied,
  validationFailed,
} from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  ScopeResolver,
  scopeCovers,
  scopeCoversAny,
  scopeGroupRead,
  scopeGroupWrite,
  type EmployeeScope,
} from "../../shared/auth/scope-resolver.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import { SensitiveRepository } from "../../shared/employee/sensitive.repository.js";
import type {
  BankAccountRow,
  CompensationRecordRow,
  TaxIdentifierRow,
} from "../../shared/employee/sensitive.repository.js";
import { TenantDekService } from "../../shared/crypto/tenant-dek.service.js";
import { isUniqueViolation } from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import {
  employeeNotFound,
  employeeInvalidTransition,
} from "./employee.errors.js";
import type {
  BankAccountBody,
  BankAccountPatchBody,
  CompensationBody,
  TaxIdentifierBody,
  TaxIdentifierPatchBody,
} from "./sensitive.dto.js";
import {
  bankPrimaryConflict,
  compensationOverlap,
  sensitiveNotFound,
  taxIdentifierExists,
} from "./sensitive.errors.js";

/**
 * The employee-core §2.3 sensitive-trio surface (P2-T10) — the DEK
 * layer's first real consumers:
 *
 *  • Gates — the rowset shape: the PARENT row gates first
 *    (`assertRowReadable`/`assertRowWritable` — out-of-scope answers
 *    404), then the §8.3 group key covers THE ROW
 *    (`scopeGroupRead`/`scopeGroupWrite`, never `holdsGroupRead`).
 *    `compensation` → `compensation:*`; `bank_accounts` → `financial:*`;
 *    `tax_identifiers` → `identity:*` (the §8.3 assignment — tax rides
 *    identity, NOT financial).
 *
 *  • Masked self-read — `financial`'s self cell is `read:masked`: the
 *    self axis returns the row with `accountNumber` = "••••"+last4 and
 *    `routingCode` masked — NEVER a decrypt, never a 403 (omission-on-
 *    read). The stored `account_number_last4` projection exists for
 *    this: masked reads touch zero plaintext.
 *
 *  • Encryption — write plaintext in → `dek1.` ciphertext out at the
 *    repository boundary (`TenantDekService`, AAD-bound per column);
 *    holder reads decrypt ONCE in this service and project. Nothing
 *    else sees either plaintext or ciphertext: DTOs carry values or
 *    masks, audit payloads carry `[REDACTED]` markers for every
 *    encrypted column AND for `amountMinor` (§11's grouped-values rule
 *    — compensation is grouped data even though it isn't encrypted).
 *
 *  • Invariants — comp windows never overlap (advisory-lock
 *    check-then-insert, the delegations precedent): a succession write
 *    closes the open-ended predecessor in-tx (the `UPDATE
 *    (effective_to)` seam); a correction supersedes (voids the named
 *    live row, never closes). Bank primary demote-then-write in one
 *    tx, raced primaries floor to 409; tax (country,type) races floor
 *    to 409. Compensation is append-only — no update/delete surface.
 *
 *  • Audit — non-owner reads of any trio surface land a
 *    `employee.<surface>.read` row (the `document.sensitive.read`
 *    precedent); writes land `<surface>.<verb>` with redacted payloads.
 */

export interface SensitiveRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

export interface CompensationDto {
  id: string;
  employeeId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  /** `13` §5 wire shape — decimal integer string of minor units. */
  amountMinor: string;
  currencyCode: string;
  payFrequency: string;
  reason: string;
  supersedesId: string | null;
  /** The correction that voided this row, if any (derived). */
  supersededBy: string | null;
  actorId: string | null;
  createdAt: string;
}

export interface BankAccountDto {
  id: string;
  employeeId: string;
  accountHolder: string;
  /** Plaintext for `financial:read` holders; "••••"+last4 for self. */
  accountNumber: string;
  /** Plaintext for holders; "••••" for self; null when unset. */
  routingCode: string | null;
  bankName: string | null;
  currencyCode: string | null;
  isPrimary: boolean;
  /** True iff the §8.3 self `read:masked` axis produced this shape. */
  masked: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TaxIdentifierDto {
  id: string;
  employeeId: string;
  country: string;
  type: string;
  /** Plaintext — `identity`'s self cell is a full `read`. */
  value: string;
  expiryDate: string | null;
  createdAt: string;
}

/** `YYYY-MM-DD` string compare — business dates, no locale. */
const FAR_DATE = "9999-12-31";
const windowEnd = (to: string | null | undefined): string => to ?? FAR_DATE;
const windowsOverlap = (
  aFrom: string,
  aTo: string | null | undefined,
  bFrom: string,
  bTo: string | null | undefined,
): boolean => aFrom < windowEnd(bTo) && bFrom < windowEnd(aTo);

const MASK = "••••";

function toCompensationDto(
  row: CompensationRecordRow,
  supersededBy: string | null = null,
): CompensationDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    effectiveFrom: row.effectiveFrom,
    effectiveTo: row.effectiveTo,
    amountMinor: row.amountMinor.toString(),
    currencyCode: row.currencyCode,
    payFrequency: row.payFrequency,
    reason: row.reason,
    supersedesId: row.supersedesId,
    supersededBy,
    actorId: row.actorId,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The §8.2 omit shape for a `identity:write`-only caller — the
 *  row's identity (country/type) + bookkeeping, NEVER the §9 value
 *  (there is no display-safe projection for it, unlike last4). */
function toOmittedTaxDto(
  row: TaxIdentifierRow,
): Omit<TaxIdentifierDto, "value"> {
  return {
    id: row.id,
    employeeId: row.employeeId,
    country: row.country,
    type: row.type,
    expiryDate: row.expiryDate,
    createdAt: row.createdAt.toISOString(),
  };
}

function toMaskedBankDto(row: BankAccountRow): BankAccountDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    accountHolder: row.accountHolder,
    accountNumber: `${MASK}${row.accountNumberLast4}`,
    routingCode: row.routingCode === null ? null : MASK,
    bankName: row.bankName,
    currencyCode: row.currencyCode,
    isPrimary: row.isPrimary,
    masked: true,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

@Injectable()
export class SensitiveService {
  constructor(
    @Inject(SensitiveRepository) private readonly repo: SensitiveRepository,
    @Inject(EmployeeRepository)
    private readonly employeeRepo: EmployeeRepository,
    @Inject(ScopeResolver) private readonly scope: ScopeResolver,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantDekService) private readonly dek: TenantDekService,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private auditEntry(
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
    extra?: Partial<AuditEntryInput>,
  ): AuditEntryInput {
    return {
      action,
      actorType: "user",
      actorId: actor.userId,
      entityType,
      entityId,
      ...meta,
      ...extra,
    };
  }

  private static readonly READ_KEYS = ["employee:read", "team:read"];

  /** Parent gate — the employee row must exist AND sit inside the
   *  caller's resolved read set (or the §8.3 self axis). */
  private async assertRowReadable(
    tx: BusinessTx,
    actor: AuthPrincipal,
    employeeId: string,
  ): Promise<EmployeeScope> {
    const employee = await this.employeeRepo.findEmployeeById(tx, employeeId);
    if (employee === undefined) throw employeeNotFound("Employee");
    const scope = await this.scope.resolve(tx, actor);
    if (
      !scopeCoversAny(scope, employeeId, SensitiveService.READ_KEYS) &&
      employeeId !== scope.ownEmployeeId
    ) {
      throw employeeNotFound("Employee");
    }
    return scope;
  }

  /** Write gate — `employee:write` covering the row (404 posture). */
  private async assertRowWritable(
    tx: BusinessTx,
    actor: AuthPrincipal,
    employeeId: string,
  ): Promise<EmployeeScope> {
    const employee = await this.employeeRepo.findEmployeeById(
      tx,
      employeeId,
      true,
    );
    if (employee === undefined) throw employeeNotFound("Employee");
    const scope = await this.scope.resolve(tx, actor);
    if (!scopeCovers(scope, employeeId, "employee:write")) {
      throw employeeNotFound("Employee");
    }
    if (employee.purgedAt !== null) {
      throw employeeInvalidTransition("Employee", "update", "purged");
    }
    return scope;
  }

  /** `financial:read` covering → plaintext; the §8.3 self cell → the
   *  masked shape (no decrypt, no deny — omit-on-read). */
  private assertBankRead(
    scope: EmployeeScope,
    employeeId: string,
  ): "holder" | "self" {
    if (scopeCovers(scope, employeeId, "financial:read")) return "holder";
    if (scopeGroupRead(scope, "financial", employeeId)) return "self";
    throw permissionDenied(["financial:read"]);
  }

  /** Non-owner reads of a restricted surface audit — the
   *  `document.sensitive.read` precedent (the exposure is the data
   *  leaving, not the lookup). */
  private async auditRead(
    tx: BusinessTx,
    scope: EmployeeScope,
    employeeId: string,
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
    ids: string[],
  ): Promise<void> {
    if (employeeId === scope.ownEmployeeId) return;
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(action, entityType, entityId, actor, meta, {
        newValues: { employeeId, ids, count: ids.length },
      }),
    );
  }

  // ── CompensationRecord (`compensation:*`, append-only) ───────────

  async listCompensation(
    employeeId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowReadable(tx, actor, employeeId);
      if (!scopeGroupRead(scope, "compensation", employeeId)) {
        throw permissionDenied(["compensation:read"]);
      }
      const rows = await this.repo.listCompensationRecords(tx, employeeId);
      const supersededBy = new Map<string, string>();
      for (const r of rows) {
        if (r.supersedesId !== null) supersededBy.set(r.supersedesId, r.id);
      }
      await this.auditRead(
        tx,
        scope,
        employeeId,
        "employee.compensation.read",
        "compensationRecord",
        employeeId,
        actor,
        meta,
        rows.map((r) => r.id),
      );
      return {
        items: rows.map((r) =>
          toCompensationDto(r, supersededBy.get(r.id) ?? null),
        ),
      };
    });
  }

  async getCompensation(
    employeeId: string,
    recordId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowReadable(tx, actor, employeeId);
      if (!scopeGroupRead(scope, "compensation", employeeId)) {
        throw permissionDenied(["compensation:read"]);
      }
      const row = await this.repo.findCompensationById(tx, recordId);
      if (row === undefined || row.employeeId !== employeeId) {
        throw sensitiveNotFound("CompensationRecord");
      }
      const superseder = await this.repo.findCompensationSuperseder(tx, row.id);
      await this.auditRead(
        tx,
        scope,
        employeeId,
        "employee.compensation.read",
        "compensationRecord",
        row.id,
        actor,
        meta,
        [row.id],
      );
      return { item: toCompensationDto(row, superseder?.id ?? null) };
    });
  }

  /**
   * The §2.3 window write — shared by the REST surface AND the §3.2
   * promotion seam (same tx, never a follow-up job):
   *
   *  1. advisory-lock the employee's comp set (check-then-insert needs
   *     one ordering point — the delegations precedent);
   *  2. live rows = the audit trail minus superseded (a correction
   *     voids its target — supersession is a pointer, not an edit);
   *  3. a correction's `supersedesId` must name a LIVE row here;
   *  4. overlaps: a succession write (no supersedesId) may close THE
   *     open-ended row when it starts strictly before the new window
   *     (UPDATE(effective_to) — the recorded seam); anything else →
   *     409 COMPENSATION_OVERLAP;
   *  5. insert + audit (amountMinor is a grouped value → redaction
   *     marker, never the amount).
   */
  async applyCompensationWrite(
    tx: BusinessTx,
    input: {
      id?: string | undefined;
      employeeId: string;
      effectiveFrom: string;
      effectiveTo?: string | null | undefined;
      amountMinor: bigint;
      currencyCode: string;
      payFrequency: "hourly" | "monthly" | "annual";
      reason: "hire" | "review" | "promotion" | "correction";
      supersedesId?: string | undefined;
      actorId?: string | undefined;
    },
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ): Promise<CompensationRecordRow> {
    const effectiveTo = input.effectiveTo ?? null;
    if (effectiveTo !== null && effectiveTo <= input.effectiveFrom) {
      throw validationFailed([
        {
          path: "effectiveTo",
          message: "effectiveTo must be after effectiveFrom",
        },
      ]);
    }
    await this.repo.acquireCompensationLock(tx, input.employeeId);
    const rows = await this.repo.listCompensationRecords(tx, input.employeeId);
    const superseded = new Set(
      rows.filter((r) => r.supersedesId !== null).map((r) => r.supersedesId!),
    );
    const live = rows.filter((r) => !superseded.has(r.id));
    const correction = input.supersedesId !== undefined;
    if (correction && !live.some((r) => r.id === input.supersedesId)) {
      throw validationFailed([
        {
          path: "supersedesId",
          message:
            "supersedesId must name a live compensation record on this employee",
        },
      ]);
    }
    for (const r of live) {
      if (r.id === input.supersedesId) continue;
      if (
        !windowsOverlap(
          r.effectiveFrom,
          r.effectiveTo,
          input.effectiveFrom,
          effectiveTo,
        )
      ) {
        continue;
      }
      if (
        !correction &&
        r.effectiveTo === null &&
        r.effectiveFrom < input.effectiveFrom
      ) {
        await this.repo.closeCompensationWindow(
          tx,
          r.id,
          input.effectiveFrom,
          actor.userId,
        );
        continue;
      }
      throw compensationOverlap();
    }
    let row: CompensationRecordRow;
    try {
      row = await this.repo.insertCompensation(tx, {
        id: input.id,
        employeeId: input.employeeId,
        effectiveFrom: input.effectiveFrom,
        effectiveTo,
        amountMinor: input.amountMinor,
        currencyCode: input.currencyCode,
        payFrequency: input.payFrequency,
        reason: input.reason,
        supersedesId: input.supersedesId ?? null,
        actorId: input.actorId ?? actor.userId,
        createdBy: input.actorId ?? actor.userId,
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw compensationOverlap();
      throw err;
    }
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "employee.compensation.created",
        "compensationRecord",
        row.id,
        actor,
        meta,
        {
          newValues: {
            employeeId: row.employeeId,
            effectiveFrom: row.effectiveFrom,
            effectiveTo: row.effectiveTo,
            currencyCode: row.currencyCode,
            payFrequency: row.payFrequency,
            reason: row.reason,
            ...(row.supersedesId === null
              ? {}
              : { supersedesId: row.supersedesId }),
            amountMinor: REDACTED,
          },
        },
      ),
    );
    return row;
  }

  async createCompensation(
    employeeId: string,
    body: CompensationBody,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "compensation", employeeId)) {
        throw permissionDenied(["compensation:write"]);
      }
      const row = await this.applyCompensationWrite(
        tx,
        {
          employeeId,
          effectiveFrom: body.effectiveFrom,
          effectiveTo: body.effectiveTo ?? null,
          amountMinor: BigInt(body.amountMinor),
          currencyCode: body.currencyCode,
          payFrequency: body.payFrequency,
          reason: body.reason,
          supersedesId: body.supersedesId,
        },
        actor,
        meta,
      );
      return { item: toCompensationDto(row) };
    });
  }

  // ── BankAccount (`financial:*` — creds encrypted, self masked) ───

  async listBankAccounts(
    employeeId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowReadable(tx, actor, employeeId);
      const via = this.assertBankRead(scope, employeeId);
      const rows = await this.repo.listBankAccounts(tx, employeeId);
      await this.auditRead(
        tx,
        scope,
        employeeId,
        "employee.bankAccount.read",
        "bankAccount",
        employeeId,
        actor,
        meta,
        rows.map((r) => r.id),
      );
      if (via === "self") {
        return { items: rows.map(toMaskedBankDto) };
      }
      const items = await Promise.all(
        rows.map((r) => this.toBankAccountDto(r)),
      );
      return { items };
    });
  }

  async getBankAccount(
    employeeId: string,
    accountId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowReadable(tx, actor, employeeId);
      const via = this.assertBankRead(scope, employeeId);
      const row = await this.repo.findBankAccountById(tx, accountId);
      if (row === undefined || row.employeeId !== employeeId) {
        throw sensitiveNotFound("BankAccount");
      }
      await this.auditRead(
        tx,
        scope,
        employeeId,
        "employee.bankAccount.read",
        "bankAccount",
        row.id,
        actor,
        meta,
        [row.id],
      );
      return {
        item:
          via === "self"
            ? toMaskedBankDto(row)
            : await this.toBankAccountDto(row),
      };
    });
  }

  async createBankAccount(
    employeeId: string,
    body: BankAccountBody,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "financial", employeeId)) {
        throw permissionDenied(["financial:write"]);
      }
      // §2.3 — a new primary clears the old IN THE SAME TX.
      if (body.isPrimary === true) {
        await this.repo.demotePrimaryBankAccounts(tx, employeeId, actor.userId);
      }
      let row: BankAccountRow;
      try {
        row = await this.repo.insertBankAccount(tx, {
          employeeId,
          accountHolder: body.accountHolder,
          accountNumber: body.accountNumber,
          routingCode: body.routingCode ?? null,
          bankName: body.bankName ?? null,
          currencyCode: body.currencyCode ?? null,
          isPrimary: body.isPrimary ?? false,
          createdBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw bankPrimaryConflict();
        throw err;
      }
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "employee.bankAccount.created",
          "bankAccount",
          row.id,
          actor,
          meta,
          { newValues: this.bankAuditValues(row) },
        ),
      );
      return { item: await this.toBankAccountDto(row) };
    });
  }

  async updateBankAccount(
    employeeId: string,
    accountId: string,
    patch: BankAccountPatchBody,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "financial", employeeId)) {
        throw permissionDenied(["financial:write"]);
      }
      const existing = await this.repo.findBankAccountById(tx, accountId, true);
      if (existing === undefined || existing.employeeId !== employeeId) {
        throw sensitiveNotFound("BankAccount");
      }
      // §8.2's omit rule applies to WRITE responses (the upsertAddress
      // precedent): the update echo must not disclose plaintext to a
      // caller without a COVERING `financial:read` — `scopeGroupRead`
      // is the self/masked class, not the holder class, so a self
      // writer and a write-only non-owner both get the masked shape.
      const holder = scopeCovers(scope, employeeId, "financial:read");
      // A no-op PATCH: authorized + resolved, then the current
      // scope-shaped projection — the update's unconditional
      // `updatedAt` would otherwise bump the row's timestamp and the
      // audit would record a write that changed nothing. A holder's
      // no-op still DISCLOSES the stored row — audit the read like
      // `getBankAccount` does (masked projections disclose nothing
      // sensitive → no audit, the listBankAccounts posture).
      if (
        patch.accountHolder === undefined &&
        patch.accountNumber === undefined &&
        patch.routingCode === undefined &&
        patch.bankName === undefined &&
        patch.currencyCode === undefined &&
        patch.isPrimary === undefined
      ) {
        if (holder) {
          await this.auditRead(
            tx,
            scope,
            employeeId,
            "employee.bankAccount.read",
            "bankAccount",
            existing.id,
            actor,
            meta,
            [existing.id],
          );
        }
        return {
          item: holder
            ? await this.toBankAccountDto(existing)
            : toMaskedBankDto(existing),
        };
      }
      if (patch.isPrimary === true && !existing.isPrimary) {
        await this.repo.demotePrimaryBankAccounts(tx, employeeId, actor.userId);
      }
      let row: BankAccountRow | undefined;
      try {
        row = await this.repo.updateBankAccount(tx, accountId, {
          accountHolder: patch.accountHolder,
          accountNumber: patch.accountNumber,
          routingCode: patch.routingCode,
          bankName: patch.bankName,
          currencyCode: patch.currencyCode,
          isPrimary: patch.isPrimary,
          updatedBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw bankPrimaryConflict();
        throw err;
      }
      if (row === undefined) throw sensitiveNotFound("BankAccount");
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "employee.bankAccount.updated",
          "bankAccount",
          accountId,
          actor,
          meta,
          {
            previousValues: this.bankAuditValues(existing, patch),
            newValues: this.bankAuditValues(row),
          },
        ),
      );
      return {
        item: holder ? await this.toBankAccountDto(row) : toMaskedBankDto(row),
      };
    });
  }

  async deleteBankAccount(
    employeeId: string,
    accountId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "financial", employeeId)) {
        throw permissionDenied(["financial:write"]);
      }
      const existing = await this.repo.findBankAccountById(tx, accountId);
      if (existing === undefined || existing.employeeId !== employeeId) {
        throw sensitiveNotFound("BankAccount");
      }
      await this.repo.deleteBankAccount(tx, accountId);
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "employee.bankAccount.deleted",
          "bankAccount",
          accountId,
          actor,
          meta,
          { previousValues: this.bankAuditValues(existing) },
        ),
      );
      return { deleted: true };
    });
  }

  /** The audit-safe bank shape — metadata + the last4 projection,
   *  markers where the §9 columns belong. Never the creds. */
  private bankAuditValues(
    row: BankAccountRow,
    patch?: BankAccountPatchBody,
  ): Record<string, unknown> {
    return {
      employeeId: row.employeeId,
      accountHolder: row.accountHolder,
      bankName: row.bankName,
      currencyCode: row.currencyCode,
      isPrimary: row.isPrimary,
      accountNumberLast4: row.accountNumberLast4,
      accountNumber: REDACTED,
      ...(row.routingCode === null ? {} : { routingCode: REDACTED }),
      ...(patch !== undefined && patch.accountNumber !== undefined
        ? { accountNumberChanged: true }
        : {}),
    };
  }

  /** Holder projection — the ONE decrypt per read. */
  private async toBankAccountDto(row: BankAccountRow): Promise<BankAccountDto> {
    const tenantId = this.tenantId();
    const [accountNumber, routingCode] = await Promise.all([
      this.dek.decryptField({
        tenantId,
        field: "bank_accounts.account_number",
        ciphertext: row.accountNumber,
      }),
      row.routingCode === null
        ? Promise.resolve(null)
        : this.dek.decryptField({
            tenantId,
            field: "bank_accounts.routing_code",
            ciphertext: row.routingCode,
          }),
    ]);
    return {
      id: row.id,
      employeeId: row.employeeId,
      accountHolder: row.accountHolder,
      accountNumber,
      routingCode,
      bankName: row.bankName,
      currencyCode: row.currencyCode,
      isPrimary: row.isPrimary,
      masked: false,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  // ── TaxIdentifier (`identity:*` — value encrypted, self reads full)

  async listTaxIdentifiers(
    employeeId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowReadable(tx, actor, employeeId);
      if (!scopeGroupRead(scope, "identity", employeeId)) {
        throw permissionDenied(["identity:read"]);
      }
      const rows = await this.repo.listTaxIdentifiers(tx, employeeId);
      await this.auditRead(
        tx,
        scope,
        employeeId,
        "employee.taxIdentifier.read",
        "taxIdentifier",
        employeeId,
        actor,
        meta,
        rows.map((r) => r.id),
      );
      const items = await Promise.all(
        rows.map((r) => this.toTaxIdentifierDto(r)),
      );
      return { items };
    });
  }

  async getTaxIdentifier(
    employeeId: string,
    identifierId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowReadable(tx, actor, employeeId);
      if (!scopeGroupRead(scope, "identity", employeeId)) {
        throw permissionDenied(["identity:read"]);
      }
      const row = await this.repo.findTaxIdentifierById(tx, identifierId);
      if (row === undefined || row.employeeId !== employeeId) {
        throw sensitiveNotFound("TaxIdentifier");
      }
      await this.auditRead(
        tx,
        scope,
        employeeId,
        "employee.taxIdentifier.read",
        "taxIdentifier",
        row.id,
        actor,
        meta,
        [row.id],
      );
      return { item: await this.toTaxIdentifierDto(row) };
    });
  }

  async createTaxIdentifier(
    employeeId: string,
    body: TaxIdentifierBody,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "identity", employeeId)) {
        throw permissionDenied(["identity:write"]);
      }
      let row: TaxIdentifierRow;
      try {
        row = await this.repo.insertTaxIdentifier(tx, {
          employeeId,
          // The (country,type) unique key is case-sensitive at the
          // DB — normalize in the SERVICE too so a caller bypassing
          // the DTO's transform can't split the key ("lk" vs "LK").
          country: body.country.toUpperCase(),
          type: body.type,
          value: body.value,
          expiryDate: body.expiryDate ?? null,
          createdBy: actor.userId,
        });
      } catch (err) {
        if (isUniqueViolation(err)) throw taxIdentifierExists();
        throw err;
      }
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "employee.taxIdentifier.created",
          "taxIdentifier",
          row.id,
          actor,
          meta,
          { newValues: this.taxAuditValues(row) },
        ),
      );
      return { item: await this.toTaxIdentifierDto(row) };
    });
  }

  async updateTaxIdentifier(
    employeeId: string,
    identifierId: string,
    patch: TaxIdentifierPatchBody,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "identity", employeeId)) {
        throw permissionDenied(["identity:write"]);
      }
      const existing = await this.repo.findTaxIdentifierById(
        tx,
        identifierId,
        true,
      );
      if (existing === undefined || existing.employeeId !== employeeId) {
        throw sensitiveNotFound("TaxIdentifier");
      }
      const readProjection = (row: TaxIdentifierRow) =>
        scopeGroupRead(scope, "identity", employeeId)
          ? this.toTaxIdentifierDto(row)
          : Promise.resolve(toOmittedTaxDto(row));
      // A no-op PATCH: authorized + resolved, then the current shape —
      // an all-undefined SET is a Drizzle 500 and there is nothing to
      // audit AS A WRITE (nothing changed). Explicit `expiryDate:
      // null` IS a write. But a no-op still DISCLOSES the stored row
      // to a read-scoped non-owner — audit the read like
      // `getTaxIdentifier` does (auditRead self-gates on the owner;
      // the omitted projection carries nothing to disclose).
      if (patch.value === undefined && patch.expiryDate === undefined) {
        if (scopeGroupRead(scope, "identity", employeeId)) {
          await this.auditRead(
            tx,
            scope,
            employeeId,
            "employee.taxIdentifier.read",
            "taxIdentifier",
            existing.id,
            actor,
            meta,
            [existing.id],
          );
        }
        return { item: await readProjection(existing) };
      }
      const row = await this.repo.updateTaxIdentifier(tx, identifierId, {
        value: patch.value,
        expiryDate: patch.expiryDate,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw sensitiveNotFound("TaxIdentifier");
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "employee.taxIdentifier.updated",
          "taxIdentifier",
          identifierId,
          actor,
          meta,
          {
            previousValues: this.taxAuditValues(existing),
            newValues: this.taxAuditValues(row),
          },
        ),
      );
      // §8.2's omit rule applies to WRITE responses too (the
      // upsertAddress precedent): an `identity:write`-only caller must
      // not learn the stored `value` through the update echo.
      return { item: await readProjection(row) };
    });
  }

  async deleteTaxIdentifier(
    employeeId: string,
    identifierId: string,
    actor: AuthPrincipal,
    meta: SensitiveRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "identity", employeeId)) {
        throw permissionDenied(["identity:write"]);
      }
      const existing = await this.repo.findTaxIdentifierById(tx, identifierId);
      if (existing === undefined || existing.employeeId !== employeeId) {
        throw sensitiveNotFound("TaxIdentifier");
      }
      await this.repo.deleteTaxIdentifier(tx, identifierId);
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(
          "employee.taxIdentifier.deleted",
          "taxIdentifier",
          identifierId,
          actor,
          meta,
          { previousValues: this.taxAuditValues(existing) },
        ),
      );
      return { deleted: true };
    });
  }

  private taxAuditValues(row: TaxIdentifierRow): Record<string, unknown> {
    return {
      employeeId: row.employeeId,
      country: row.country,
      type: row.type,
      expiryDate: row.expiryDate,
      value: REDACTED,
    };
  }

  private async toTaxIdentifierDto(
    row: TaxIdentifierRow,
  ): Promise<TaxIdentifierDto> {
    const value = await this.dek.decryptField({
      tenantId: this.tenantId(),
      field: "tax_identifiers.value",
      ciphertext: row.value,
    });
    return {
      id: row.id,
      employeeId: row.employeeId,
      country: row.country,
      type: row.type,
      value,
      expiryDate: row.expiryDate,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
