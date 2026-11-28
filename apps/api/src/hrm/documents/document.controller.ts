import type { DataEnvelope } from "@myofficehrm/contracts";
import type { StorageProvider } from "@myofficehrm/sdk";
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
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request, Response } from "express";

import {
  CurrentUser,
  Public,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import { validationFailed } from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { contentDisposition } from "../../shared/documents/filename.js";
import { STORAGE_PROVIDER } from "../../shared/documents/storage-provider.js";
import type { StoredUpload } from "../../shared/documents/upload-storage.engine.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import {
  bulkRestoreBody,
  documentPatchBody,
  listQuery,
  parseBody,
  purgeBody,
  uploadFields,
  uuidParam,
  type UploadFields,
} from "./document.dto.js";
import {
  DocumentService,
  type DocumentRequestMeta,
} from "./document.service.js";
import { fileTokenInvalid } from "./document.errors.js";

/**
 * The documents surface (P2-T7 — employee-core §5 + spec `03` §8/§9/
 * §10): the admin half of the upload → scan → serve pipeline; the ESS
 * self-upload surface (`/documents` under `13` §1) is P2-T11's and
 * rides the same service.
 *
 *   `POST   /employees/:id/documents`   — multipart upload
 *     (`file` part + text fields; the `FileUpload` component's FormData
 *     maps straight on). Bytes stream to the StorageProvider under a
 *     generated key BEFORE the service runs — a gate reject leaves no
 *     row and no bytes. `documents:write`.
 *   `GET    /employees/:id/documents`   — `?view=list|archived|purged`
 *     + `documentType` + cursor pagination. No route permission
 *     (P2-T8): `documents:read` must cover the PARENT row — a bounded
 *     `scope_*` grant sees only its bound — OR the §8.3 self column
 *     (`read:non-sensitive`) on the caller's own record; the purged
 *     view stays sysadmin-role-gated at the service.
 *   `GET    /documents/:id`             — doc + its FileObject block
 *     (same gate; a sensitive doc read by a non-owner audits).
 *   `PATCH  /documents/:id`             — metadata only: documentType,
 *     issuingCountry, expiryDate, sensitive. `fileObjectId`, `status`,
 *     and the §10 columns are NEVER writable here (`documents:write`
 *     covering the doc's row).
 *   `POST   /documents/:id/download`    — the §9 signed issuance:
 *     visibility-first then `status='clean'` (quarantined = 403,
 *     still-scanning = 409 + lazy rescan), then a short-TTL token +
 *     the `document.download.issued` audit row. No route permission —
 *     `documents:download` covering the row, or the §8.3 self column
 *     (`download:non-sensitive` on the caller's own record).
 *   `GET    /files/:id/content?token=`  — `@Public`, the token IS the
 *     authorization (no session on a raw download); both gates are
 *     re-checked — the token never resurrects a file that left
 *     `clean` or a document that left the live layer.
 *
 * §10 visibility transitions (domain profile — audit events only,
 * the pipeline `status` is never written by them):
 *   `POST   /documents/:id/archive`   — `documents:archive`.
 *   `POST   /documents/restore` bulk + `POST /documents/:id/restore`
 *     (`{ids}` only — no status prompt) — `documents:restore`.
 *   `POST   /documents/:id/purge`     — `documents:purge` + reason.
 *   `POST   /documents/:id/unpurge`   — system-administrator role.
 *   `DELETE /documents/:id`           — hard delete: creator |
 *     `documents:hard-delete` | sysadmin AND zero references; retires
 *     doc row → file row → storage bytes.
 */
@Controller()
export class DocumentController {
  constructor(
    @Inject(DocumentService) private readonly service: DocumentService,
    @Inject(STORAGE_PROVIDER)
    private readonly storage: StorageProvider,
  ) {}

  // ── Upload + reads ────────────────────────────────────────────────

  @RequiresPermissions("documents:write")
  @Post("employees/:id/documents")
  @UseInterceptors(FileInterceptor("file"))
  async upload(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @UploadedFile() file: StoredUpload | undefined,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    if (file === undefined) {
      throw validationFailed([
        { path: "file", message: "a `file` multipart part is required" },
      ]);
    }
    // The engine already stored the bytes — cleanup between here and
    // the service hand-off is THIS layer's ownership (multer's
    // `_removeFile` only fires on ITS failures, never on validation).
    let employeeId: string;
    let fields: UploadFields;
    try {
      employeeId = parseBody(uuidParam, id);
      fields = parseBody(uploadFields, body ?? {});
    } catch (error) {
      await this.storage
        .delete({ bucket: file.bucket, key: file.storageKey })
        .catch(() => {});
      throw error;
    }
    // §13 §5 — `Idempotency-Key` is honored on every document create;
    // a replayed key answers the first mint, never a second upload.
    return this.envelope(
      request,
      await this.service.upload(
        employeeId,
        fields,
        file,
        principal,
        meta(request),
        idempotencyKey === undefined ? {} : { idempotencyKey },
      ),
    );
  }

  // No @RequiresPermissions — `documents:read` covering the parent row
  // | the §8.3 self column is object-level (the service resolves scope).
  @Get("employees/:id/documents")
  async list(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(
      request,
      await this.service.list(
        parseBody(uuidParam, id),
        q,
        principal,
        meta(request),
      ),
    );
  }

  // No @RequiresPermissions — same object-level gate as the list.
  @Get("documents/:id")
  async get(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.get(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("documents:write")
  @Patch("documents/:id")
  async update(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(documentPatchBody, body);
    return this.envelope(
      request,
      await this.service.update(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── The §9 signed path ────────────────────────────────────────────

  // No @RequiresPermissions — `documents:download` covering the row |
  // the self column (`download:non-sensitive`) is object-level.
  @Post("documents/:id/download")
  async issueDownload(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.issueDownload(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // `@Public` — a raw download carries no session; the token is the
  // authorization (single file, tenant-bound, short TTL). Both serve
  // gates re-check inside — the mint does not bless bytes forever.
  @Public()
  @Get("files/:fileObjectId/content")
  async content(
    @Param("fileObjectId") id: string,
    @Query("token") token: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (token === undefined || token === "") throw fileTokenInvalid();
    const { file, stream } = await this.service.fetchContent(
      parseBody(uuidParam, id),
      token,
    );
    response.setHeader(
      "Content-Type",
      file.mimeDetected ?? "application/octet-stream",
    );
    response.setHeader(
      "Content-Disposition",
      contentDisposition(file.originalName),
    );
    response.setHeader("Content-Length", String(file.sizeBytes));
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cache-Control", "private, no-store");
    return new StreamableFile(stream);
  }

  // ── §10 visibility transitions (audit events, NEVER `status`) ────

  @RequiresPermissions("documents:archive")
  @Post("documents/:id/archive")
  async archive(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.archive(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("documents:restore")
  @Post("documents/restore")
  async restoreBulk(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(bulkRestoreBody, body);
    return this.envelope(
      request,
      await this.service.restoreBulk(input.ids, principal, meta(request)),
    );
  }

  @RequiresPermissions("documents:restore")
  @Post("documents/:id/restore")
  async restore(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.restore(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("documents:purge")
  @Post("documents/:id/purge")
  async purge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(purgeBody, body);
    return this.envelope(
      request,
      await this.service.purge(
        parseBody(uuidParam, id),
        input.reason,
        principal,
        meta(request),
      ),
    );
  }

  // No @RequiresPermissions — §10 binds the system-administrator ROLE,
  // which the permission set cannot express; the service enforces it.
  @Post("documents/:id/unpurge")
  async unpurge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.unpurge(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // No @RequiresPermissions — §10's OR-gate (creator |
  // documents:hard-delete | sysadmin role) lives at the service; a
  // cross-tenant id stays a 404 before the gate evaluates.
  @Delete("documents/:id")
  async hardDelete(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.hardDelete(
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

function meta(request: Request): DocumentRequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  const requestId = requestIdOf(request);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}
