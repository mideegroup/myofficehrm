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
  contactBody,
  contactPatchBody,
  delegationBody,
  dependantBody,
  dependantPatchBody,
  noteBody,
  notePatchBody,
  qualificationBody,
  qualificationPatchBody,
  skillBody,
  skillPatchBody,
} from "./rowset.dto.js";
import { RowsetService, type RowsetRequestMeta } from "./rowset.service.js";

/**
 * The employee-core §6 row-set surface (P2-T8) — employee-scoped CRUD
 * under `/employees/:id/…`:
 *
 *   `GET|POST|PATCH|DELETE /employees/:id/notes[/:noteId]` — `notes`
 *     field group: the WHOLE sub-resource needs `notes:read`/`notes:write`
 *     covering THE ROW (the `addresses` precedent — group gates a
 *     resource, not just columns); every write also needs
 *     `employee:write`.
 *   `GET|POST|PATCH|DELETE /employees/:id/emergency-contacts[/:cid]` —
 *     base `employee:read`/`employee:write` on a row the caller can see;
 *     one `is_primary` contact per employee (partial unique index).
 *   `GET|POST|PATCH|DELETE /employees/:id/dependants[/:did]` — same.
 *   `GET|POST|PATCH|DELETE /employees/:id/skills[/:sid]` — same.
 *   `GET|POST|PATCH|DELETE /employees/:id/qualifications[/:qid]` — same.
 *   `POST|GET /employees/:id/delegations` + `POST /delegations/:id/revoke`
 *     — acting-approver COVERAGE (§6/`03` §9): the delegator's
 *     self-service or an `employee:write` admin; never a permission
 *     grant. Expiry is date-driven — revoked/expired rows never resolve.
 *
 * Read routes carry NO @RequiresPermissions: the row-scope gate
 * (`employee:read` | `team:read` covering | the §8.3 self axis) is
 * object-level — the service resolves it. Write routes keep
 * `employee:write` (a self has no §6 write path in Phase 2; the
 * delegation endpoints are the exception — delegator self-service is
 * object-level too).
 */
@Controller()
export class RowsetController {
  constructor(@Inject(RowsetService) private readonly service: RowsetService) {}

  // ── EmployeeNote (`notes` group) ──────────────────────────────────

  @Get("employees/:id/notes")
  async listNotes(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listNotes(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @Get("employees/:id/notes/:noteId")
  async getNote(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("noteId") noteId: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getNote(
        parseBody(uuidParam, id),
        parseBody(uuidParam, noteId),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Post("employees/:id/notes")
  async createNote(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(noteBody, body);
    return this.envelope(
      request,
      await this.service.createNote(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Patch("employees/:id/notes/:noteId")
  async updateNote(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("noteId") noteId: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(notePatchBody, body);
    return this.envelope(
      request,
      await this.service.updateNote(
        parseBody(uuidParam, id),
        parseBody(uuidParam, noteId),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Delete("employees/:id/notes/:noteId")
  async deleteNote(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("noteId") noteId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.deleteNote(
        parseBody(uuidParam, id),
        parseBody(uuidParam, noteId),
        principal,
        meta(request),
      ),
    );
  }

  // ── EmergencyContact ─────────────────────────────────────────────

  @Get("employees/:id/emergency-contacts")
  async listContacts(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listContacts(parseBody(uuidParam, id), principal),
    );
  }

  @Get("employees/:id/emergency-contacts/:contactId")
  async getContact(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("contactId") contactId: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getContact(
        parseBody(uuidParam, id),
        parseBody(uuidParam, contactId),
        principal,
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Post("employees/:id/emergency-contacts")
  async createContact(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(contactBody, body);
    return this.envelope(
      request,
      await this.service.createContact(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Patch("employees/:id/emergency-contacts/:contactId")
  async updateContact(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("contactId") contactId: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(contactPatchBody, body);
    return this.envelope(
      request,
      await this.service.updateContact(
        parseBody(uuidParam, id),
        parseBody(uuidParam, contactId),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Delete("employees/:id/emergency-contacts/:contactId")
  async deleteContact(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("contactId") contactId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.deleteContact(
        parseBody(uuidParam, id),
        parseBody(uuidParam, contactId),
        principal,
        meta(request),
      ),
    );
  }

  // ── EmployeeDependent ────────────────────────────────────────────

  @Get("employees/:id/dependants")
  async listDependants(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listDependants(parseBody(uuidParam, id), principal),
    );
  }

  @Get("employees/:id/dependants/:dependantId")
  async getDependant(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("dependantId") dependantId: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getDependant(
        parseBody(uuidParam, id),
        parseBody(uuidParam, dependantId),
        principal,
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Post("employees/:id/dependants")
  async createDependant(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(dependantBody, body);
    return this.envelope(
      request,
      await this.service.createDependant(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Patch("employees/:id/dependants/:dependantId")
  async updateDependant(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("dependantId") dependantId: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(dependantPatchBody, body);
    return this.envelope(
      request,
      await this.service.updateDependant(
        parseBody(uuidParam, id),
        parseBody(uuidParam, dependantId),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Delete("employees/:id/dependants/:dependantId")
  async deleteDependant(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("dependantId") dependantId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.deleteDependant(
        parseBody(uuidParam, id),
        parseBody(uuidParam, dependantId),
        principal,
        meta(request),
      ),
    );
  }

  // ── Skill ─────────────────────────────────────────────────────────

  @Get("employees/:id/skills")
  async listSkills(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listSkills(parseBody(uuidParam, id), principal),
    );
  }

  @Get("employees/:id/skills/:skillId")
  async getSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("skillId") skillId: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getSkill(
        parseBody(uuidParam, id),
        parseBody(uuidParam, skillId),
        principal,
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Post("employees/:id/skills")
  async createSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(skillBody, body);
    return this.envelope(
      request,
      await this.service.createSkill(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Patch("employees/:id/skills/:skillId")
  async updateSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("skillId") skillId: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(skillPatchBody, body);
    return this.envelope(
      request,
      await this.service.updateSkill(
        parseBody(uuidParam, id),
        parseBody(uuidParam, skillId),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Delete("employees/:id/skills/:skillId")
  async deleteSkill(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("skillId") skillId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.deleteSkill(
        parseBody(uuidParam, id),
        parseBody(uuidParam, skillId),
        principal,
        meta(request),
      ),
    );
  }

  // ── Qualification ─────────────────────────────────────────────────

  @Get("employees/:id/qualifications")
  async listQualifications(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listQualifications(
        parseBody(uuidParam, id),
        principal,
      ),
    );
  }

  @Get("employees/:id/qualifications/:qualificationId")
  async getQualification(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("qualificationId") qualificationId: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getQualification(
        parseBody(uuidParam, id),
        parseBody(uuidParam, qualificationId),
        principal,
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Post("employees/:id/qualifications")
  async createQualification(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(qualificationBody, body);
    return this.envelope(
      request,
      await this.service.createQualification(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Patch("employees/:id/qualifications/:qualificationId")
  async updateQualification(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("qualificationId") qualificationId: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(qualificationPatchBody, body);
    return this.envelope(
      request,
      await this.service.updateQualification(
        parseBody(uuidParam, id),
        parseBody(uuidParam, qualificationId),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Delete("employees/:id/qualifications/:qualificationId")
  async deleteQualification(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("qualificationId") qualificationId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.deleteQualification(
        parseBody(uuidParam, id),
        parseBody(uuidParam, qualificationId),
        principal,
        meta(request),
      ),
    );
  }

  // ── Delegation (coverage — never a grant) ─────────────────────────
  //
  // No @RequiresPermissions anywhere: the delegator self-service path
  // is object-level (delegatorId === the actor's own linked employee)
  // OR `employee:write` covering the delegator's row — the service
  // evaluates both.

  @Post("employees/:id/delegations")
  async createDelegation(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(delegationBody, body);
    return this.envelope(
      request,
      await this.service.createDelegation(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @Get("employees/:id/delegations")
  async listDelegations(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listDelegations(parseBody(uuidParam, id), principal),
    );
  }

  @Get("delegations/:id")
  async getDelegation(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getDelegation(parseBody(uuidParam, id), principal),
    );
  }

  @Post("delegations/:id/revoke")
  async revokeDelegation(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.revokeDelegation(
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

function meta(request: Request): RowsetRequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  const requestId = requestIdOf(request);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}
