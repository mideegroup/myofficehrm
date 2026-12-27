import type { DataEnvelope, EssMeData } from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";

import { CurrentUser } from "../shared/auth/decorators.js";
import { validationFailed } from "../shared/auth/errors.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import { SkipsRowversionCheck } from "../shared/concurrency/skips-rowversion-check.decorator.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import { TenantContext } from "../shared/tenancy/tenant-context.js";
import {
  selfProfilePatchBody,
  type SelfProfilePatchBody,
} from "../hrm/employee/employee.dto.js";
import { employeeNotLinked } from "../hrm/employee/employee.errors.js";
import { EMPLOYEE_RECORD_TYPE } from "../hrm/employee/employee.record-type.js";
import { EmployeeService } from "../hrm/employee/employee.service.js";
import {
  contactBody,
  contactPatchBody,
  dependantBody,
  dependantPatchBody,
  type ContactBody,
  type ContactPatchBody,
  type DependantBody,
  type DependantPatchBody,
} from "../hrm/employee/rowset.dto.js";
import { RowsetService } from "../hrm/employee/rowset.service.js";
import { SensitiveService } from "../hrm/employee/sensitive.service.js";
import { parseBody, requestMeta, uuidParam } from "./ess.dto.js";

/**
 * The ESS `me` surface (P2-T11 — `13` §1 Phase-2 subset, employee-core
 * §10). `/bff/v1/` is the FIRST-PARTY `13` namespace — thin by law:
 * every handler resolves request metadata + delegates to the domain
 * services; the self axis (`ScopeResolver.ownEmployeeId` + §8.3's self
 * column) IS the authorization, enforced inside those services.
 *
 *   `GET    /bff/v1/me`                          — §2.1's link chain:
 *     identity + linked employee + tenant; `employee: null` unlinked
 *     (a clean response, never an error).
 *   `GET    /bff/v1/me/profile`                  — the own-record
 *     composite: employee DTO + addresses + contacts + dependants +
 *     compensation + MASKED bank + tax identifiers — everything the
 *     §8.3 self column reads (notes are structurally absent: the self
 *     cell is `never`). Unlinked → 404 EMPLOYEE_NOT_LINKED.
 *   `PATCH  /bff/v1/me/profile`                  — §10's Phase-2
 *     carve-out: `preferredName`/`phone` ONLY. Any other key is a
 *     per-field 422 (VALIDATION_FAILED details) — grouped self-writes
 *     ride Phase-3's approval-gated PATCH; a silent drop is the
 *     defect this refuse shape exists to prevent.
 *   `GET|POST /bff/v1/me/emergency-contacts[/:id]` + PATCH/DELETE —
 *     own §6 rows through `RowsetService`'s self axis.
 *   `GET|POST /bff/v1/me/dependants[/:id]` + PATCH/DELETE — same.
 */
@Controller("bff/v1/me")
export class EssMeController {
  constructor(
    @Inject(EmployeeService) private readonly employees: EmployeeService,
    @Inject(RowsetService) private readonly rowset: RowsetService,
    @Inject(SensitiveService) private readonly sensitive: SensitiveService,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  @Get()
  async me(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    const employee = await this.employees.selfProfile(principal);
    const ctx = this.context.require();
    const data: EssMeData = {
      user: { id: principal.userId, ...principal.user },
      employee,
      tenant: {
        id: ctx.tenantId,
        ...(ctx.slug === undefined ? {} : { slug: ctx.slug }),
        ...(ctx.name === undefined ? {} : { name: ctx.name }),
      },
    };
    return this.envelope(request, data);
  }

  /** The own-record composite — one fan-out across the domain
   *  services, each re-gating through the self axis (the BFF
   *  composes; it never reads). Grouped sections a self CAN'T read
   *  (notes) have no surface to omit — they're simply never called. */
  @Get("profile")
  async profile(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    const employee = await this.employees.selfProfile(principal, {
      includeCustomFields: true,
    });
    if (employee === null) throw employeeNotLinked();
    const m = requestMeta(request);
    // The composite is unconditional by construction — every section
    // below is §8.3 self-READABLE today, so the fan-out can't 403.
    // Invariant: a section may join this list ONLY while its matrix
    // self cell reads (if a row ever flips to self-`never`, the
    // section leaves the composite — the whole response must never
    // 403 over a section a self can't see).
    const [addresses, contacts, dependants, compensation, bank, tax, jobs] =
      await Promise.all([
        this.employees.listAddresses(employee.id, principal, m),
        this.rowset.listContacts(employee.id, principal),
        this.rowset.listDependants(employee.id, principal),
        this.sensitive.listCompensation(employee.id, principal, m),
        this.sensitive.listBankAccounts(employee.id, principal, m),
        this.sensitive.listTaxIdentifiers(employee.id, principal, m),
        this.employees.listEmployments(employee.id, principal),
      ]);
    return this.envelope(request, {
      employee,
      addresses: addresses.items,
      employments: jobs.items,
      contacts: contacts.items,
      dependants: dependants.items,
      compensation: compensation.items,
      bankAccounts: bank.items,
      taxIdentifiers: tax.items,
    });
  }

  @SkipsRowversionCheck({
    recordType: EMPLOYEE_RECORD_TYPE,
    reason: "self-service clients do not send a version yet",
  })
  @Patch("profile")
  async updateProfile(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const parsed = parseBody(selfProfilePatchBody, body ?? {});
    // §10's loud deny — every key past the base-field carve-out + the
    // engine-gated customFields patch names itself in the per-field 422;
    // nothing is silently dropped.
    const extras = Object.keys(parsed).filter(
      (k) => k !== "preferredName" && k !== "phone" && k !== "customFields",
    );
    if (extras.length > 0) {
      throw validationFailed(
        extras.map((path) => ({
          path,
          message:
            "field is not writable through self-service — grouped " +
            "fields are approval-gated (Phase 3)",
        })),
      );
    }
    const patch: SelfProfilePatchBody = {
      ...(parsed.preferredName === undefined
        ? {}
        : { preferredName: parsed.preferredName }),
      ...(parsed.phone === undefined ? {} : { phone: parsed.phone }),
      ...(parsed.customFields === undefined
        ? {}
        : { customFields: parsed.customFields }),
    };
    return this.envelope(
      request,
      await this.employees.updateSelfProfile(
        patch,
        principal,
        requestMeta(request),
      ),
    );
  }

  // ── §6 own rows — contacts ───────────────────────────────────────

  @Get("emergency-contacts")
  async listContacts(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(request, await this.rowset.listOwnContacts(principal));
  }

  @Post("emergency-contacts")
  async createContact(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    const input: ContactBody = parseBody(contactBody, body ?? {});
    return this.envelope(
      request,
      await this.rowset.createOwnContact(
        input,
        principal,
        requestMeta(request),
        idempotencyKey,
      ),
    );
  }

  @Patch("emergency-contacts/:contactId")
  async updateContact(
    @CurrentUser() principal: AuthPrincipal,
    @Param("contactId") contactId: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input: ContactPatchBody = parseBody(contactPatchBody, body ?? {});
    return this.envelope(
      request,
      await this.rowset.updateOwnContact(
        parseBody(uuidParam, contactId),
        input,
        principal,
        requestMeta(request),
      ),
    );
  }

  @Delete("emergency-contacts/:contactId")
  async deleteContact(
    @CurrentUser() principal: AuthPrincipal,
    @Param("contactId") contactId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.rowset.deleteOwnContact(
        parseBody(uuidParam, contactId),
        principal,
        requestMeta(request),
      ),
    );
  }

  // ── §6 own rows — dependants ─────────────────────────────────────

  @Get("dependants")
  async listDependants(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.rowset.listOwnDependants(principal),
    );
  }

  @Post("dependants")
  async createDependant(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    const input: DependantBody = parseBody(dependantBody, body ?? {});
    return this.envelope(
      request,
      await this.rowset.createOwnDependant(
        input,
        principal,
        requestMeta(request),
        idempotencyKey,
      ),
    );
  }

  @Patch("dependants/:dependantId")
  async updateDependant(
    @CurrentUser() principal: AuthPrincipal,
    @Param("dependantId") dependantId: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input: DependantPatchBody = parseBody(dependantPatchBody, body ?? {});
    return this.envelope(
      request,
      await this.rowset.updateOwnDependant(
        parseBody(uuidParam, dependantId),
        input,
        principal,
        requestMeta(request),
      ),
    );
  }

  @Delete("dependants/:dependantId")
  async deleteDependant(
    @CurrentUser() principal: AuthPrincipal,
    @Param("dependantId") dependantId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.rowset.deleteOwnDependant(
        parseBody(uuidParam, dependantId),
        principal,
        requestMeta(request),
      ),
    );
  }

  private envelope<T>(request: RequestWithId, result: T): DataEnvelope<T> {
    return { data: result, requestId: resolveRequestId(request) };
  }
}
