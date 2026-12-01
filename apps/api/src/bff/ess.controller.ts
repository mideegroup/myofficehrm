import {
  ESS_CONTRACT_VERSION,
  type DataEnvelope,
  type EssCapabilitiesData,
} from "@myofficehrm/contracts";
import type { StorageProvider } from "@myofficehrm/sdk";
import { FORM_TARGETS } from "@myofficehrm/studio-schemas";
import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request } from "express";

import { CurrentUser } from "../shared/auth/decorators.js";
import { validationFailed } from "../shared/auth/errors.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import type { Env } from "../shared/config/env.schema.js";
import { STORAGE_PROVIDER } from "../shared/documents/storage-provider.js";
import type { StoredUpload } from "../shared/documents/upload-storage.engine.js";
import { EntitlementCheckService } from "../shared/entitlement/entitlement-check.service.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import { StudioEngineService } from "../shared/studio/studio-engine.service.js";
import { studioHostNotFound } from "../shared/studio/studio.errors.js";
import { DocumentService } from "../hrm/documents/document.service.js";
import { employeeNotLinked } from "../hrm/employee/employee.errors.js";
import { EmployeeService } from "../hrm/employee/employee.service.js";
import {
  essDocumentQuery,
  essUploadFields,
  pageQuery,
  parseBody,
  requestMeta,
  uuidParam,
  type EssUploadFields,
} from "./ess.dto.js";

/**
 * The ESS session surface (P2-T11 — `13` §1 Phase-2 subset +
 * employee-core §10). Thin by law: controllers carry §5's
 * conventions and delegate; the services own every gate.
 *
 *   `GET  /bff/v1/capabilities`   — §3's mechanism, honest by
 *     construction: the module map is the literal ship-list of this
 *     build (unshipped surface reads `false`, never absent — the key
 *     set is contract vocabulary), `features` is the tenant's
 *     resolved entitlement snapshot verbatim, `limits` the upload/
 *     page bounds. AUTHENTICATED (recorded decision): the payload is
 *     tenant-scoped — an unauthenticated call has no snapshot to
 *     describe; the session-start call happens post-login anyway.
 *   `GET  /bff/v1/documents`      — own non-sensitive docs (§8.3's
 *     `read:non-sensitive` — the QUERY filters).
 *   `POST /bff/v1/documents`      — `employeeSubmittable` types only;
 *     `Idempotency-Key` replays to the first mint (§5).
 *   `GET  /bff/v1/documents/:id/content` — the §9 signed issuance
 *     (`{url, expiresIn}` — same payload the admin download mint
 *     returns; the url rides the existing `@Public` file fetch).
 *   `GET  /bff/v1/directory`      — tenant-wide live coworkers, §8.3's
 *     directory subset (base fields only — never grouped data).
 *   `GET  /bff/v1/team`           — the `team:read` subtree; a
 *     non-holder 403s (recorded non-manager shape).
 */
@Controller("bff/v1")
export class EssController {
  constructor(
    @Inject(EmployeeService) private readonly employees: EmployeeService,
    @Inject(DocumentService) private readonly documents: DocumentService,
    @Inject(StudioEngineService) private readonly studio: StudioEngineService,
    @Inject(EntitlementCheckService)
    private readonly entitlements: EntitlementCheckService,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    @Inject(ConfigService) config: ConfigService<Env, true>,
  ) {
    this.limits = {
      documentUploadMaxBytes: config.get("FILE_MAX_BYTES", { infer: true }),
      downloadTokenTtlSeconds: config.get("FILE_DOWNLOAD_TTL_SECONDS", {
        infer: true,
      }),
      listPageSizeMax: 500,
    };
  }

  private readonly limits: EssCapabilitiesData["limits"];

  @Get("capabilities")
  async capabilities(@Req() request: RequestWithId) {
    const snapshot = await this.entitlements.snapshot();
    // The module map is the literal ship-list — Phase-2 mounts
    // me/profile/documents/directory/team and nothing else; a client
    // feature-degrades off `false`, which is why unshipped modules
    // are present-but-false rather than missing.
    const data: EssCapabilitiesData = {
      contractVersion: ESS_CONTRACT_VERSION,
      modules: {
        me: true,
        profile: true,
        documents: true,
        directory: true,
        team: true,
        // P3-T7 — the §1 leave + approvals rows are mounted.
        leave: true,
        attendance: false,
        schedule: false,
        approvals: true,
        payslips: false,
        // P3-T8 — the §1 notifications rows mount with the derivation.
        notifications: true,
        // D-P2-2 — no package-registration seam exists yet; when one
        // lands this flips dynamically.
        ask: false,
      },
      features: snapshot?.features ?? {},
      limits: this.limits,
      deprecations: [],
    };
    return this.envelope(request, data);
  }

  /** config-engine §11 — the self-axis resolved descriptor. The subject is
   *  resolved fresh from the caller's CURRENT linked employee before the
   *  engine cache key is formed; an unlinked account 404s and a relinked
   *  account can never reuse reference state cached under the former row.
   *  `{target}` is the closed FORM_TARGETS registry, never a free string. */
  @Get("forms/:target")
  async form(
    @CurrentUser() principal: AuthPrincipal,
    @Param("target") target: string,
    @Req() request: RequestWithId,
  ) {
    const formTarget = FORM_TARGETS.find((candidate) => candidate === target);
    if (formTarget === undefined) throw studioHostNotFound("Form target");
    const employeeId = await this.employees.selfEmployeeId(principal);
    if (employeeId === undefined) throw employeeNotLinked();
    return this.envelope(
      request,
      await this.studio.resolveForm(formTarget, "self", {
        principal,
        subjectEmployeeId: employeeId,
      }),
    );
  }

  @Get("documents")
  async listDocuments(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(essDocumentQuery, query ?? {});
    return this.envelope(
      request,
      await this.documents.listOwn(q, principal, requestMeta(request)),
    );
  }

  @Post("documents")
  @UseInterceptors(FileInterceptor("file"))
  async uploadDocument(
    @CurrentUser() principal: AuthPrincipal,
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
    let fields: EssUploadFields;
    try {
      fields = parseBody(essUploadFields, body ?? {});
    } catch (error) {
      // Same drop-on-reject ownership as the HRM upload route — the
      // engine stored the bytes before validation ran.
      await this.storage
        .delete({ bucket: file.bucket, key: file.storageKey })
        .catch(() => {});
      throw error;
    }
    return this.envelope(
      request,
      await this.documents.uploadOwn(
        fields,
        file,
        principal,
        requestMeta(request),
        idempotencyKey,
      ),
    );
  }

  /** `GET …/{id}/content` — the §9 issuance surface: mints the
   *  signed descriptor for the caller's own clean document.
   *  Don't-disclose posture (matches the platform surface): another
   *  employee's id answers 404 before any group gate evaluates; an
   *  own SENSITIVE doc 403s on `download:non-sensitive`. */
  @Get("documents/:id/content")
  async documentContent(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.documents.issueDownloadOwn(
        parseBody(uuidParam, id),
        principal,
        requestMeta(request),
      ),
    );
  }

  @Get("directory")
  async directory(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(pageQuery, query ?? {});
    return this.envelope(request, await this.employees.directory(q, principal));
  }

  @Get("team")
  async team(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(pageQuery, query ?? {});
    return this.envelope(request, await this.employees.team(q, principal));
  }

  private envelope<T>(request: RequestWithId, result: T): DataEnvelope<T> {
    return { data: result, requestId: resolveRequestId(request) };
  }
}
