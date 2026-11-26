import type { DataEnvelope } from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Query,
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
import { parseBody, uuidParam } from "../employee/employee.dto.js";
import { catalogQuery, mergeBody, purgeBody } from "./catalog.dto.js";
import { CatalogService, type CatalogRequestMeta } from "./catalog.service.js";

/**
 * The §6 tenant-catalog surface (P2-T8 retrofit) — two concrete
 * catalogs (`/skills`, `/qualification-types`), never polymorphic.
 *
 *   `GET /:catalog?q=` — the picker suggestion endpoint (auto-populate +
 *     did-you-mean + archived-merged redirects, `canCreateNew` drives
 *     "add anyway"). NO decorator: the service OR-gates `*:read` with
 *     `employee:write` — a caller writing an employee's rows needs
 *     picker suggestions without catalog-admin keys.
 *   `POST /:catalog/:id/merge` — repoint refs → tombstone → archive in
 *     one tx; merge-into-archived forbidden (`*:write`).
 *   `POST /:catalog/:id/promote|demote` — `is_default` suggestion
 *     visibility only (`*:write`).
 *   Lifecycle — §10 reference profile on the per-domain keys:
 *     archive (`*:archive`, merge-first: inbound refs reject) /
 *     restore (`*:restore`) / purge (`*:purge` + reason) / unpurge
 *     (system-administrator role) / DELETE (hard delete — privilege +
 *     zero-refs gated at the service).
 */
@Controller()
export class CatalogController {
  constructor(
    @Inject(CatalogService) private readonly service: CatalogService,
  ) {}

  // ── Skills ────────────────────────────────────────────────────────

  @Get("skills")
  async suggestSkills(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(catalogQuery, query ?? {});
    return this.envelope(
      request,
      await this.service.suggestSkills(q.q, principal),
    );
  }

  @Get("skills/:id")
  async getSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getSkill(parseBody(uuidParam, id), principal),
    );
  }

  @RequiresPermissions("skills:write")
  @Post("skills/:id/merge")
  async mergeSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(mergeBody, body);
    return this.envelope(
      request,
      await this.service.mergeSkill(
        parseBody(uuidParam, id),
        input.toId,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("skills:write")
  @Post("skills/:id/promote")
  async promoteSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.promoteSkill(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("skills:write")
  @Post("skills/:id/demote")
  async demoteSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.demoteSkill(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("skills:archive")
  @Post("skills/:id/archive")
  async archiveSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.archive(
        "skills",
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("skills:restore")
  @Post("skills/:id/restore")
  async restoreSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.restore(
        "skills",
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("skills:purge")
  @Post("skills/:id/purge")
  async purgeSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(purgeBody, body);
    return this.envelope(
      request,
      await this.service.purge(
        "skills",
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @Post("skills/:id/unpurge")
  async unpurgeSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.unpurge(
        "skills",
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @Delete("skills/:id")
  async hardDeleteSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.hardDelete(
        "skills",
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // ── Qualification types ───────────────────────────────────────────

  @Get("qualification-types")
  async suggestQualificationTypes(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(catalogQuery, query ?? {});
    return this.envelope(
      request,
      await this.service.suggestQualificationTypes(q.q, principal),
    );
  }

  @Get("qualification-types/:id")
  async getQualificationType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getQualificationType(
        parseBody(uuidParam, id),
        principal,
      ),
    );
  }

  @RequiresPermissions("qualification-types:write")
  @Post("qualification-types/:id/merge")
  async mergeQualificationType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(mergeBody, body);
    return this.envelope(
      request,
      await this.service.mergeQualificationType(
        parseBody(uuidParam, id),
        input.toId,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("qualification-types:write")
  @Post("qualification-types/:id/promote")
  async promoteQualificationType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.promoteQualificationType(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("qualification-types:write")
  @Post("qualification-types/:id/demote")
  async demoteQualificationType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.demoteQualificationType(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("qualification-types:archive")
  @Post("qualification-types/:id/archive")
  async archiveQualificationType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.archive(
        "qualification-types",
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("qualification-types:restore")
  @Post("qualification-types/:id/restore")
  async restoreQualificationType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.restore(
        "qualification-types",
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("qualification-types:purge")
  @Post("qualification-types/:id/purge")
  async purgeQualificationType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(purgeBody, body);
    return this.envelope(
      request,
      await this.service.purge(
        "qualification-types",
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @Post("qualification-types/:id/unpurge")
  async unpurgeQualificationType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.unpurge(
        "qualification-types",
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @Delete("qualification-types/:id")
  async hardDeleteQualificationType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.hardDelete(
        "qualification-types",
        parseBody(uuidParam, id),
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

function meta(request: Request): CatalogRequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  const requestId = requestIdOf(request);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}
