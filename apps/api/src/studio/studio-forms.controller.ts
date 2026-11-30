import type { DataEnvelope } from "@myofficehrm/contracts";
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
  Query,
  Req,
} from "@nestjs/common";

import { CurrentUser, RequiresPermissions } from "../shared/auth/decorators.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import {
  createFormBody,
  listFormsQuery,
  parseFormInput,
  patchFormBody,
  purgeFormBody,
  uuidOrNotFound,
  validateFormBody,
} from "./studio-forms.dto.js";
import {
  StudioFormsService,
  type StudioRequestMeta,
} from "./studio-forms.service.js";
import { studioDefNotFound } from "./studio.errors.js";

function meta(request: RequestWithId): StudioRequestMeta {
  const ip = request.ip;
  const userAgent = request.headers["user-agent"];
  return {
    requestId: resolveRequestId(request),
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(userAgent === undefined ? {} : { userAgent }),
  };
}

function envelope<T>(request: RequestWithId, data: T): DataEnvelope<T> {
  return { data, requestId: resolveRequestId(request) };
}

@Controller("studio/forms")
export class StudioFormsController {
  constructor(
    @Inject(StudioFormsService) private readonly forms: StudioFormsService,
  ) {}

  @RequiresPermissions("studio:read")
  @Get()
  async list(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.list(parseFormInput(listFormsQuery, query), principal),
    );
  }

  @RequiresPermissions("studio:write")
  @Post()
  async create(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.create(
        parseFormInput(createFormBody, body),
        idempotencyKey,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:write")
  @Post("validate")
  async validate(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(validateFormBody, body);
    return envelope(
      request,
      await this.forms.validateDraft(
        input.key,
        { sections: input.sections },
        principal,
      ),
    );
  }

  @RequiresPermissions("studio:read")
  @Get(":id")
  async get(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.get(uuidOrNotFound(id, studioDefNotFound), principal),
    );
  }

  @RequiresPermissions("studio:write")
  @Patch(":id")
  async patch(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.patch(
        uuidOrNotFound(id, studioDefNotFound),
        parseFormInput(patchFormBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:write")
  @Post(":id/revise")
  async revise(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.revise(
        uuidOrNotFound(id, studioDefNotFound),
        principal,
        meta(request),
        idempotencyKey,
      ),
    );
  }

  @RequiresPermissions("studio:publish")
  @Post(":id/publish")
  async publish(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.publish(
        uuidOrNotFound(id, studioDefNotFound),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:publish")
  @Post(":id/unpublish")
  async unpublish(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.unpublish(
        uuidOrNotFound(id, studioDefNotFound),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:archive")
  @Post(":id/archive")
  async archive(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.archive(
        uuidOrNotFound(id, studioDefNotFound),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:restore")
  @Post(":id/restore")
  async restore(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.restore(
        uuidOrNotFound(id, studioDefNotFound),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:purge")
  @Post(":id/purge")
  async purge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(purgeFormBody, body);
    return envelope(
      request,
      await this.forms.purge(
        uuidOrNotFound(id, studioDefNotFound),
        input.reason,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:purge")
  @Post(":id/unpurge")
  async unpurge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.unpurge(
        uuidOrNotFound(id, studioDefNotFound),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:hard-delete")
  @Delete(":id")
  async hardDelete(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.forms.hardDelete(
        uuidOrNotFound(id, studioDefNotFound),
        principal,
        meta(request),
      ),
    );
  }
}
