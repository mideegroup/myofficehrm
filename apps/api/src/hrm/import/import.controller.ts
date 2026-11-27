import type { DataEnvelope } from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request } from "express";

import {
  CurrentUser,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import { validationFailed } from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type { StoredUpload } from "../../shared/documents/upload-storage.engine.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import type { EmployeeRequestMeta } from "../employee/employee.service.js";
import { listQuery, parseBody, stageFields, uuidParam } from "./import.dto.js";
import { ImportService } from "./import.service.js";

/**
 * The import surface (P2-T9, employee-core §7 + spec `03` §8):
 *
 *   `POST /imports/employees`          — multipart stage: the `file`
 *     part's bytes are already stored under a generated key when the
 *     service runs; text fields carry the optional job-level
 *     `sendInvite` flag + the confirmed header `mapping` JSON. Writes
 *     FileObject + ImportJob(`staged`) + an `import.validate`
 *     scheduled job in one tx, drives the AV scan post-commit —
 *     §7.1's clean gate. `employee:import`.
 *   `GET  /imports/employees`          — recent jobs (newest page).
 *   `GET  /imports/employees/:id`      — status + `summary` (the
 *     dry-run preview once `validating`, the per-row truth once
 *     `done`; `fileStatus` surfaces the scan state).
 *   `POST /imports/employees/:id/confirm` — the dry-run → `importing`
 *     flip + `import.execute` enqueue. `employee:import`.
 *
 * No synchronous import work happens in-request: parse/resolve/write
 * all ride `scheduled_jobs` — the 10 MB/5 000-row caps bind in the
 * handler, never on the request worker.
 */
@Controller()
export class ImportController {
  constructor(@Inject(ImportService) private readonly service: ImportService) {}

  @RequiresPermissions("employee:import")
  @Post("imports/employees")
  @UseInterceptors(FileInterceptor("file"))
  async stage(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @UploadedFile() file: StoredUpload | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    if (file === undefined) {
      throw validationFailed([
        { path: "file", message: "a `file` multipart part is required" },
      ]);
    }
    const fields = parseBody(stageFields, body ?? {});
    return this.envelope(
      request,
      await this.service.stage(file, fields, principal, meta(request)),
    );
  }

  @RequiresPermissions("employee:import")
  @Get("imports/employees")
  async list(@Query() query: unknown, @Req() request: RequestWithId) {
    parseBody(listQuery, query ?? {});
    return this.envelope(request, await this.service.list());
  }

  @RequiresPermissions("employee:import")
  @Get("imports/employees/:id")
  async get(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.service.get(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("employee:import")
  @Post("imports/employees/:id/confirm")
  async confirm(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.confirm(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // ── Envelope plumbing ─────────────────────────────────────────────

  private envelope<T>(request: RequestWithId, result: T): DataEnvelope<T> {
    return { data: result, requestId: resolveRequestId(request) };
  }
}

function meta(request: Request): EmployeeRequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  const requestId = resolveRequestId(request as RequestWithId);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}
