import type {
  DataEnvelope,
  RecordLock,
  RecordLockPage,
  ReleaseRecordLockResult,
} from "@myofficehrm/contracts";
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

import { parseBody } from "../../shared/auth/auth.dto.js";
import {
  CurrentUser,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type { RecordRequest } from "../../shared/concurrency/contract/index.js";
import { RecordLockService } from "../../shared/concurrency/record-lock.service.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import {
  recordLockKey,
  recordLockListQuery,
  uuidParam,
} from "./record-locks.dto.js";

/**
 * Record locks (`02` §10.1, config-engine §7.5) for every record type that
 * opts in:
 *
 *   `POST   /record-locks`                        — take, or resume the
 *     caller's own; `409 RECORD_LOCKED` names the holder. No permission
 *     key here: the record type's own edit rule decides.
 *   `DELETE /record-locks/:recordType/:recordId`  — release the caller's
 *     own; `released: false` when they hold none.
 *   `GET    /record-locks`                        — `record-locks:read`.
 *   `POST   /record-locks/:id/force-unlock`       — `record-locks:unlock`,
 *     audited.
 *
 * Studio workspace locks are a different mechanism and never appear here.
 */
@Controller("record-locks")
export class RecordLocksController {
  constructor(
    @Inject(RecordLockService) private readonly locks: RecordLockService,
  ) {}

  @Post()
  async take(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<RecordLock>> {
    return envelope(
      request,
      await this.locks.take(
        parseBody(recordLockKey, body),
        principal,
        requestFacts(request),
      ),
    );
  }

  @Delete(":recordType/:recordId")
  async release(
    @CurrentUser() principal: AuthPrincipal,
    @Param() params: unknown,
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<ReleaseRecordLockResult>> {
    const key = parseBody(recordLockKey, params);
    return envelope(request, {
      released: await this.locks.release(key, principal),
    });
  }

  @RequiresPermissions("record-locks:read")
  @Get()
  async list(
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<RecordLockPage>> {
    return envelope(
      request,
      await this.locks.list(parseBody(recordLockListQuery, query ?? {})),
    );
  }

  @RequiresPermissions("record-locks:unlock")
  @Post(":id/force-unlock")
  async forceUnlock(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<RecordLock>> {
    return envelope(
      request,
      await this.locks.forceUnlock(
        parseBody(uuidParam, id),
        principal,
        requestFacts(request),
      ),
    );
  }
}

function envelope<T>(request: RequestWithId, data: T): DataEnvelope<T> {
  return { data, requestId: resolveRequestId(request) };
}

function requestFacts(request: Request & RequestWithId): RecordRequest {
  const userAgent = request.headers["user-agent"];
  return {
    ...(request.ip === undefined || request.ip === ""
      ? {}
      : { ip: request.ip }),
    ...(userAgent === undefined ? {} : { userAgent }),
    requestId: resolveRequestId(request),
  };
}
