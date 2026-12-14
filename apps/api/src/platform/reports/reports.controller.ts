import type { DataEnvelope } from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";

import {
  CurrentUser,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  ReportAdminService,
  type ReportRequestMeta,
} from "../../shared/reporting/report-admin.service.js";
import { ReportService } from "../../shared/reporting/report.service.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import { parseBody } from "../../shared/auth/auth.dto.js";

import {
  definitionDetailWire,
  definitionSummaryWire,
  executionWire,
  reportQueryBodySchema,
  uuidParam,
} from "./reports.dto.js";

function envelope<T>(request: RequestWithId, data: T): DataEnvelope<T> {
  return { data, requestId: resolveRequestId(request) };
}

function meta(request: RequestWithId): ReportRequestMeta {
  const ip = request.ip;
  const userAgent = request.headers["user-agent"];
  return {
    requestId: resolveRequestId(request),
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(userAgent === undefined ? {} : { userAgent }),
  };
}

/**
 * Report administration + execution surface (workflow-reporting §15.1 —
 * the route list verbatim). Reporting is platform REST, never ESS
 * (`13` §7): nothing here enters the BFF. Definition administration
 * mirrors the workflow controller shape — flat `report:*` keys per the
 * §13.1 key map. Execution routes split deliberately: `query`/`export`
 * carry the flat execute/export keys, while `download` carries NO flat
 * key because issuance authority is requester-or-`report:export` and the
 * service evaluates it (T7's posture — the workflow instance routes are
 * the same shape); `cancel` is `report:export`-gated inside the service
 * as well, so the flat key here is documentation, not the enforcement.
 */
@Controller("reports")
export class ReportsController {
  constructor(
    @Inject(ReportService) private readonly reports: ReportService,
    @Inject(ReportAdminService) private readonly admin: ReportAdminService,
  ) {}

  @RequiresPermissions("report:read")
  @Get("definitions/export")
  async exportDefinitions(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.admin.export(principal, meta(request)));
  }

  @RequiresPermissions("report:write")
  @Post("definitions/import")
  async importDefinitions(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.admin.import(
        body,
        principal,
        meta(request),
        idempotencyKey?.trim() === "" ? undefined : idempotencyKey,
      ),
    );
  }

  @RequiresPermissions("report:read")
  @Post("definitions/validate")
  async validateDefinition(
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.admin.validate(body));
  }

  @RequiresPermissions("report:read")
  @Get("definitions")
  async listDefinitions(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const result = await this.admin.list(query, principal);
    return envelope(request, {
      ...result,
      items: result.items.map(definitionSummaryWire),
    });
  }

  @RequiresPermissions("report:write")
  @Post("definitions")
  async createDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.create(
          body,
          principal,
          meta(request),
          idempotencyKey?.trim() === "" ? undefined : idempotencyKey,
        ),
      ),
    );
  }

  @RequiresPermissions("report:read")
  @Get("definitions/:id")
  async getDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.get(parseBody(uuidParam, id), principal),
      ),
    );
  }

  @RequiresPermissions("report:write")
  @Patch("definitions/:id")
  async patchDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.patch(
          parseBody(uuidParam, id),
          body,
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("report:write")
  @Post("definitions/:id/revise")
  async reviseDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.revise(
          parseBody(uuidParam, id),
          body,
          principal,
          meta(request),
          idempotencyKey?.trim() === "" ? undefined : idempotencyKey,
        ),
      ),
    );
  }

  @RequiresPermissions("report:publish")
  @Post("definitions/:id/publish")
  async publishDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.publish(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("report:publish")
  @Post("definitions/:id/unpublish")
  async unpublishDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.unpublish(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("report:archive")
  @Post("definitions/:id/archive")
  async archiveDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.archive(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("report:restore")
  @Post("definitions/:id/restore")
  async restoreDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.restore(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("report:purge")
  @Post("definitions/:id/purge")
  async purgeDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.purge(
          parseBody(uuidParam, id),
          body,
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("report:purge")
  @Post("definitions/:id/unpurge")
  async unpurgeDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.unpurge(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("report:hard-delete")
  @Delete("definitions/:id")
  async hardDeleteDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.admin.hardDelete(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // ── Execution surface — the published version row is the contract ──

  @RequiresPermissions("report:execute")
  @Post("definitions/:id/query")
  async queryDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseBody(reportQueryBodySchema, body ?? {});
    const table = await this.reports.executeTable(
      principal,
      parseBody(uuidParam, id),
      {
        ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
        ...(input.pageSize === undefined ? {} : { pageSize: input.pageSize }),
      },
    );
    // §15.2 verbatim — exactly four fields. The engine's synthetic
    // executionId is audit-trail correlation for the grouped-read row,
    // never a retrievable execution; exposing it would invite clients to
    // GET a 404 and leaks internal machinery for zero client value.
    return envelope(request, {
      columns: table.columns,
      rows: table.rows,
      nextCursor: table.nextCursor ?? null,
      governor: table.governor,
    });
  }

  /** §14.3/§15.1 — 202 with the ReportExecution ROW, honestly async: the
   *  bytes do not exist yet and never travel this route. Download is a
   *  separate authorized issuance. */
  @RequiresPermissions("report:export")
  @HttpCode(202)
  @Post("definitions/:id/export")
  async exportExecution(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      executionWire(
        await this.reports.requestExport(
          principal,
          parseBody(uuidParam, id),
          idempotencyKey?.trim() === "" ? undefined : idempotencyKey,
        ),
      ),
    );
  }

  @RequiresPermissions("report:read")
  @Get("executions/:id")
  async getExecution(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      executionWire(
        await this.reports.getExecution(principal, parseBody(uuidParam, id)),
      ),
    );
  }

  @RequiresPermissions("report:export")
  @Post("executions/:id/cancel")
  async cancelExecution(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      executionWire(
        await this.reports.cancelExecution(principal, parseBody(uuidParam, id)),
      ),
    );
  }

  // No @RequiresPermissions — issuance authority is requester-or-
  // `report:export` and the service evaluates it per execution (the
  // artifact carries scoped data, so the object-level check IS the
  // authorization, never the guessable path).
  @Post("executions/:id/download")
  async downloadExecution(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.reports.issueDownload(principal, parseBody(uuidParam, id)),
    );
  }
}
