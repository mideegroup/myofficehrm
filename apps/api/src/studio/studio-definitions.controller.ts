import type { DataEnvelope } from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Post,
  Query,
  Req,
} from "@nestjs/common";

import {
  STUDIO_DEFINITION_KINDS,
  STUDIO_EXPORT_DEFAULT_KINDS,
  type DefKind,
} from "@myofficehrm/studio-schemas";

import { CurrentUser, RequiresPermissions } from "../shared/auth/decorators.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import { studioValidationFailed } from "../shared/studio/studio.errors.js";
import {
  StudioDefinitionsService,
  type StudioRequestMeta,
} from "./studio-definitions.service.js";

function envelope<T>(request: RequestWithId, data: T): DataEnvelope<T> {
  return { data, requestId: resolveRequestId(request) };
}

function meta(request: RequestWithId): StudioRequestMeta {
  const ip = request.ip;
  const userAgent = request.headers["user-agent"];
  return {
    requestId: resolveRequestId(request),
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(userAgent === undefined ? {} : { userAgent }),
  };
}

@Controller("studio/definitions")
export class StudioDefinitionsController {
  constructor(
    @Inject(StudioDefinitionsService)
    private readonly definitions: StudioDefinitionsService,
  ) {}

  @RequiresPermissions("studio:read")
  @Get("export")
  async export(
    @CurrentUser() principal: AuthPrincipal,
    @Query("kinds") kinds: string | undefined,
    @Req() request: RequestWithId,
  ) {
    const all: readonly string[] = STUDIO_DEFINITION_KINDS;
    const selected =
      kinds === undefined || kinds.trim() === ""
        ? STUDIO_EXPORT_DEFAULT_KINDS
        : kinds.split(",").map((kind) => kind.trim());
    const invalid = selected.find((kind) => !all.includes(kind));
    if (invalid !== undefined) {
      throw studioValidationFailed([
        {
          path: "kinds",
          code: "bad-value-type",
          message: `unknown definition kind '${invalid}'`,
        },
      ]);
    }
    return envelope(
      request,
      await this.definitions.export(
        selected as DefKind[],
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:write")
  @Post("import")
  async import(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.definitions.import(
        body,
        principal,
        meta(request),
        idempotencyKey?.trim() === "" ? undefined : idempotencyKey,
      ),
    );
  }
}
