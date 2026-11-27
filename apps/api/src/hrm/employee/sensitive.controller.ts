import type { DataEnvelope } from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";

import {
  CurrentUser,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import { parseBody, uuidParam } from "./employee.dto.js";
import {
  bankAccountBody,
  bankAccountPatchBody,
  compensationBody,
  taxIdentifierBody,
  taxIdentifierPatchBody,
} from "./sensitive.dto.js";
import {
  SensitiveService,
  type SensitiveRequestMeta,
} from "./sensitive.service.js";

/**
 * The employee-core §2.3 sensitive-trio surface (P2-T10) —
 * `/employees/:id/…` under the rowset shape:
 *
 *   `GET|POST /employees/:id/compensation[/:recordId]` — the append-only
 *     compensation log (`compensation` group): succession writes close
 *     the open window in-tx; corrections supersede (supersedesId);
 *     there is NO update/delete route — history never edits.
 *   `GET|POST|PATCH|DELETE /employees/:id/bank-accounts[/:bid]` —
 *     `financial` group: §9-encrypted credentials; the §8.3 self axis
 *     is `read:masked` (••••+last4, never a decrypt).
 *   `GET|POST|PATCH|DELETE /employees/:id/tax-identifiers[/:tid]` —
 *     `identity` group: `value` encrypted; (country,type) unique per
 *     employee; self axis is plain `read`.
 *
 * Read routes carry NO @RequiresPermissions (object-level row scope +
 * group coverage resolved in the service — the rowset convention).
 * Write routes keep `employee:write`; the service additionally gates
 * the group write key covering the row.
 */
@Controller()
export class SensitiveController {
  constructor(
    @Inject(SensitiveService) private readonly service: SensitiveService,
  ) {}

  // ── CompensationRecord ───────────────────────────────────────────

  @Get("employees/:id/compensation")
  async listCompensation(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listCompensation(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @Get("employees/:id/compensation/:recordId")
  async getCompensation(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("recordId") recordId: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getCompensation(
        parseBody(uuidParam, id),
        parseBody(uuidParam, recordId),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Post("employees/:id/compensation")
  async createCompensation(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(compensationBody, body);
    return this.envelope(
      request,
      await this.service.createCompensation(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── BankAccount ──────────────────────────────────────────────────

  @Get("employees/:id/bank-accounts")
  async listBankAccounts(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listBankAccounts(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @Get("employees/:id/bank-accounts/:accountId")
  async getBankAccount(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("accountId") accountId: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getBankAccount(
        parseBody(uuidParam, id),
        parseBody(uuidParam, accountId),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Post("employees/:id/bank-accounts")
  async createBankAccount(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(bankAccountBody, body);
    return this.envelope(
      request,
      await this.service.createBankAccount(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Patch("employees/:id/bank-accounts/:accountId")
  async updateBankAccount(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("accountId") accountId: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(bankAccountPatchBody, body);
    return this.envelope(
      request,
      await this.service.updateBankAccount(
        parseBody(uuidParam, id),
        parseBody(uuidParam, accountId),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Delete("employees/:id/bank-accounts/:accountId")
  async deleteBankAccount(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("accountId") accountId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.deleteBankAccount(
        parseBody(uuidParam, id),
        parseBody(uuidParam, accountId),
        principal,
        meta(request),
      ),
    );
  }

  // ── TaxIdentifier ────────────────────────────────────────────────

  @Get("employees/:id/tax-identifiers")
  async listTaxIdentifiers(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listTaxIdentifiers(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @Get("employees/:id/tax-identifiers/:identifierId")
  async getTaxIdentifier(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("identifierId") identifierId: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getTaxIdentifier(
        parseBody(uuidParam, id),
        parseBody(uuidParam, identifierId),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Post("employees/:id/tax-identifiers")
  async createTaxIdentifier(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(taxIdentifierBody, body);
    return this.envelope(
      request,
      await this.service.createTaxIdentifier(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Patch("employees/:id/tax-identifiers/:identifierId")
  async updateTaxIdentifier(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("identifierId") identifierId: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(taxIdentifierPatchBody, body);
    return this.envelope(
      request,
      await this.service.updateTaxIdentifier(
        parseBody(uuidParam, id),
        parseBody(uuidParam, identifierId),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Delete("employees/:id/tax-identifiers/:identifierId")
  async deleteTaxIdentifier(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("identifierId") identifierId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.deleteTaxIdentifier(
        parseBody(uuidParam, id),
        parseBody(uuidParam, identifierId),
        principal,
        meta(request),
      ),
    );
  }

  // ── Envelope plumbing ─────────────────────────────────────────────

  private envelope<T>(request: RequestWithId, result: T): DataEnvelope<T> {
    return { data: result, requestId: requestIdOf(request) };
  }
}

function requestIdOf(request: RequestWithId): string {
  return resolveRequestId(request);
}

function meta(request: Request): SensitiveRequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  const requestId = requestIdOf(request);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}
