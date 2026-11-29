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
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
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

import type { StoredUpload } from "../../shared/documents/upload-storage.engine.js";
import { validationFailed } from "../../shared/auth/errors.js";

import {
  cancelRequestBody,
  createRequestBody,
  decisionBody,
  leavePolicyCreateBody,
  leavePolicyPatchBody,
  leaveTypeCreateBody,
  leaveTypePatchBody,
  listAdjustmentsQuery,
  listBalancesQuery,
  listEntitlementsQuery,
  listPoliciesQuery,
  listRequestsQuery,
  listTypesQuery,
  parseBody,
  postAdjustmentBody,
  postEntitlementBody,
  purgeBody,
  uuidParam,
} from "./leave.dto.js";
import { LeaveService, type LeaveRequestMeta } from "./leave.service.js";

/**
 * The leave admin surface (P3-T2 — leave.md §10.1 verbatim):
 *
 *   `GET|POST /leave/types`, `GET|PATCH /leave/types/:id`,
 *   `POST /leave/types/:id/{archive,restore,purge,unpurge}`,
 *   `DELETE /leave/types/:id`,
 *   `GET|POST /leave/policies`, `GET|PATCH /leave/policies/:id`,
 *   `GET|POST /leave/entitlements`, `GET /leave/balances`,
 *   `GET|POST /leave/adjustments`            (P3-T3 — the ledger).
 *
 * Route posture — every route is tenant-resolved + authenticated;
 * reads carry `leave:read`, mutations `leave:write` + the §9.1
 * lifecycle keys (`leave:archive`/`restore`/`purge`). The global
 * guards deny unauthenticated/permissionless requests before a
 * handler runs — 401 `UNAUTHENTICATED` / 403 `PERMISSION_DENIED`.
 * Cross-tenant ids are RLS-invisible: reads return 404 `NOT_FOUND`.
 *
 * `?view=list|archived|purged` selects §10's lifecycle view on every
 * list read — `purged` is system-administrator-role-gated (the view
 * is a visibility-state partition, never a namespace).
 *
 * Lifecycle — the `03` §10 transition set on the single reference-
 * profile entity: `POST types/:id/archive` (`leave:archive`),
 * `POST types/:id/restore` (`leave:restore`), `POST types/:id/purge`
 * (`leave:purge` + reason in the audit payload), `POST
 * types/:id/unpurge` (system-administrator ROLE — no permission key
 * expresses it), `DELETE types/:id` (hard delete — privilege +
 * zero-refs gated at the service). Policies carry NO lifecycle
 * endpoints — a history entity's domain state is its window.
 *
 * POSTs honor the `Idempotency-Key` header per `02` §10's convention:
 * admin POSTs carry no key column (that's `leave_requests`' T5
 * surface) — the code-reservation unique + the §3.1 overlap check are
 * the replay convergence (a retried POST lands the same row or the
 * domain error, never a duplicate).
 */
@Controller("leave")
export class LeaveController {
  constructor(@Inject(LeaveService) private readonly leave: LeaveService) {}

  // ── LeaveType — §2's seeded-set catalog ───────────────────────────

  @RequiresPermissions("leave:read")
  @Get("types")
  async listTypes(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listTypesQuery, query ?? {});
    return this.envelope(request, await this.leave.listTypes(q, principal));
  }

  @RequiresPermissions("leave:read")
  @Get("types/:id")
  async getType(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.leave.getType(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("leave:write")
  @Post("types")
  async createType(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(leaveTypeCreateBody, body);
    return this.envelope(
      request,
      await this.leave.createType(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("leave:write")
  @Patch("types/:id")
  async updateType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(leaveTypePatchBody, body);
    return this.envelope(
      request,
      await this.leave.updateType(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── LeaveType — §10 lifecycle (the four-state transition set) ─────
  //
  //   POST types/:id/archive   Active|Inactive → Archived
  //   POST types/:id/restore   Archived → Active
  //   POST types/:id/purge     Archived → Purged (+ reason)
  //   POST types/:id/unpurge   Purged → Archived (sysadmin role)
  //   DELETE types/:id         hard delete (privilege + zero-refs)

  @RequiresPermissions("leave:archive")
  @Post("types/:id/archive")
  async archiveType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.archiveType(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("leave:restore")
  @Post("types/:id/restore")
  async restoreType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.restoreType(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("leave:purge")
  @Post("types/:id/purge")
  async purgeType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(purgeBody, body);
    return this.envelope(
      request,
      await this.leave.purgeType(
        parseBody(uuidParam, id),
        input.reason,
        principal,
        meta(request),
      ),
    );
  }

  // No @RequiresPermissions — §10 binds the system-administrator ROLE,
  // which the permission set cannot express; the service enforces it.
  @Post("types/:id/unpurge")
  async unpurgeType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.unpurgeType(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // No @RequiresPermissions — §10's hard-delete gate is an OR over
  // creator / `leave:hard-delete` / system-administrator; the service
  // checks it FIRST (a denied actor learns nothing about the
  // reference graph), then the zero-reference rule.
  @Delete("types/:id")
  async hardDeleteType(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.hardDeleteType(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // ── LeavePolicy — §3's effective-dated windows ────────────────────

  @RequiresPermissions("leave:read")
  @Get("policies")
  async listPolicies(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listPoliciesQuery, query ?? {});
    return this.envelope(request, await this.leave.listPolicies(q, principal));
  }

  @RequiresPermissions("leave:read")
  @Get("policies/:id")
  async getPolicy(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.leave.getPolicy(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("leave:write")
  @Post("policies")
  async createPolicy(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(leavePolicyCreateBody, body);
    return this.envelope(
      request,
      await this.leave.createPolicy(input, principal, meta(request)),
    );
  }

  /** §3.1/§10.1 — the window-close ONLY: `effectiveTo` early-close on
   *  the live window, free end-reshape on a FUTURE window; every
   *  criteria/rate edit is a POST supersession, never a PATCH. */
  @RequiresPermissions("leave:write")
  @Patch("policies/:id")
  async patchPolicy(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(leavePolicyPatchBody, body);
    return this.envelope(
      request,
      await this.leave.patchPolicy(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── P3-T3 — the ledger surfaces (§4/§6, §9.2, §10.1) ─────────────
  //
  //   GET|POST /leave/entitlements   manual grant posting
  //   GET      /leave/balances       materialized rows + derived available
  //   GET|POST /leave/adjustments    the correction ledger
  //
  // The GETs carry NO @RequiresPermissions — §9.2's read axes are an
  // OR: `leave:read`/`team:read` scoped coverage OR the self axis
  // (`ownEmployeeId`), and the decorator can't express "key OR self".
  // The service's scope-intersect answers out-of-scope with 404
  // (never a leak); POSTs still gate `leave:write` at the route —
  // ledger writes have NO self axis.

  @Get("entitlements")
  async listEntitlements(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listEntitlementsQuery, query ?? {});
    return this.envelope(
      request,
      await this.leave.listEntitlements(q, principal),
    );
  }

  @RequiresPermissions("leave:write")
  @Post("entitlements")
  async postEntitlement(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(postEntitlementBody, body);
    // §10.1 conventions — `Idempotency-Key` honored: a replayed key
    // answers the first mint, never a second posting.
    return this.envelope(
      request,
      await this.leave.postEntitlement(
        input,
        principal,
        meta(request),
        idempotencyKey === undefined ? {} : { idempotencyKey },
      ),
    );
  }

  @Get("balances")
  async listBalances(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listBalancesQuery, query ?? {});
    return this.envelope(request, await this.leave.listBalances(q, principal));
  }

  @Get("adjustments")
  async listAdjustments(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listAdjustmentsQuery, query ?? {});
    return this.envelope(
      request,
      await this.leave.listAdjustments(q, principal),
    );
  }

  @RequiresPermissions("leave:write")
  @Post("adjustments")
  async postAdjustment(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(postAdjustmentBody, body);
    return this.envelope(
      request,
      await this.leave.postAdjustment(
        input,
        principal,
        meta(request),
        idempotencyKey === undefined ? {} : { idempotencyKey },
      ),
    );
  }

  // ── P3-T5 — LeaveRequest write paths (§8.1's transition table) ───
  //
  //   POST /leave/requests                       draft | direct submit
  //   POST /leave/requests/:id/submit            draft → submitted
  //   POST /leave/requests/:id/cancel            open → cancelled
  //   POST /leave/requests/:id/decision          the §7.3 decide alias
  //   GET  /leave/requests[/:id]                 §9.2's read axes
  //   POST /leave/requests/attachments           §11's bare FileObject
  //   POST /leave/requests/:id/attachment/download  §11 signed serve
  //
  // NONE carry @RequiresPermissions — the write axes are ORs the
  // decorator can't express (self | leave:write-covered for filing;
  // the §7.3 three paths for decide; own OR read-covered for the
  // GETs). The service gates inside the write tx; out-of-scope
  // answers 404, never a disclosing 403 (the T3 posture).

  @Post("requests")
  async createRequest(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(createRequestBody, body);
    return this.envelope(
      request,
      await this.leave.createRequest(
        input,
        principal,
        meta(request),
        idempotencyKey === undefined ? {} : { idempotencyKey },
      ),
    );
  }

  /** §11's upload mount — the shared multer engine streams bytes into
   *  storage before this runs; the service mints the bare FileObject.
   *  Any authenticated principal may stage (the file claims nothing
   *  until a request references it — recorded §11 posture). */
  @Post("requests/attachments")
  @UseInterceptors(FileInterceptor("file"))
  async uploadAttachment(
    @CurrentUser() principal: AuthPrincipal,
    @UploadedFile() file: StoredUpload | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    if (file === undefined) {
      throw validationFailed([
        { path: "file", message: "a `file` multipart part is required" },
      ]);
    }
    return this.envelope(
      request,
      await this.leave.uploadAttachment(file, principal, meta(request)),
    );
  }

  @Get("requests")
  async listRequests(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listRequestsQuery, query ?? {});
    return this.envelope(request, await this.leave.listRequests(q, principal));
  }

  @Get("requests/:id")
  async getRequest(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.getRequest(parseBody(uuidParam, id), principal),
    );
  }

  @Post("requests/:id/submit")
  async submitRequest(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.submitRequest(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @Post("requests/:id/cancel")
  async cancelRequest(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(cancelRequestBody, body ?? {});
    return this.envelope(
      request,
      await this.leave.cancelRequest(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  /** §10.1's `/decision` — the `leave:approve` override alias PLUS
   *  the assignee/delegate paths (the core's §7.3 authorization runs
   *  inside the decide tx). */
  @Post("requests/:id/decision")
  async decideRequest(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(decisionBody, body ?? {});
    return this.envelope(
      request,
      await this.leave.decideRequest(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
        idempotencyKey === undefined ? {} : { idempotencyKey },
      ),
    );
  }

  @Post("requests/:id/attachment/download")
  async issueRequestAttachment(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.issueRequestAttachment(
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

function meta(request: Request): LeaveRequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  const requestId = requestIdOf(request);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}

function requestIdOf(request: RequestWithId): string {
  return request.requestId ?? resolveRequestId(request);
}
