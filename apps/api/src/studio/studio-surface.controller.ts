import type { DataEnvelope } from "@myofficehrm/contracts";
import { Body, Controller, Get, Inject, Put, Query, Req } from "@nestjs/common";
import { z } from "zod";

import {
  DASHBOARD_TARGETS,
  FIELD_BINDINGS,
  FIELD_GROUPS,
  FIELD_TYPES,
  FORM_TARGETS,
  ICON_SET,
  LAYOUTS,
  MENU_TARGETS,
  NAV_ROUTE_REGISTRY,
  PERMITTED_THEME_TOKENS,
  SCHEME_NAMES,
  WIDGET_REGISTRY,
} from "@myofficehrm/studio-schemas";

import { CurrentUser, RequiresPermissions } from "../shared/auth/decorators.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import { StudioEngineService } from "../shared/studio/studio-engine.service.js";
import { studioValidationFailed } from "../shared/studio/studio.errors.js";
import { zodIssuesToStudio } from "./studio-forms.dto.js";
import {
  StudioLayoutService,
  type StudioRequestMeta,
} from "./studio-layout.service.js";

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

function invalid(path: string, code: string, message: string): never {
  throw studioValidationFailed([{ path, code, message }]);
}

function propSchemaSummary(schema: z.ZodType): unknown {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json["$schema"];
  return json;
}

function registryPalette() {
  return {
    widgets: Object.values(WIDGET_REGISTRY).map((widget) => ({
      componentId: widget.componentId,
      title: widget.title,
      propSchema: propSchemaSummary(widget.propSchema),
      defaultSize: widget.defaultSize,
      ...("requiredModule" in widget && widget.requiredModule !== undefined
        ? { requiredModule: widget.requiredModule }
        : {}),
    })),
    navRoutes: NAV_ROUTE_REGISTRY,
    fieldBindings: FIELD_BINDINGS,
    formTargets: FORM_TARGETS,
    menuTargets: MENU_TARGETS,
    dashboardTargets: DASHBOARD_TARGETS,
    layouts: LAYOUTS,
    schemeNames: SCHEME_NAMES,
    iconSet: ICON_SET,
    permittedThemeTokens: PERMITTED_THEME_TOKENS,
    fieldTypes: FIELD_TYPES,
    fieldGroups: FIELD_GROUPS,
  };
}

function closedMember(
  value: unknown,
  members: readonly string[],
  path: string,
  code: string,
): string {
  if (typeof value !== "string" || !members.includes(value)) {
    invalid(path, code, `${path} must be a closed-registry member`);
  }
  return value;
}

function surfaceAxis(value: unknown): string {
  if (value === undefined) return "admin";
  if (typeof value !== "string") {
    invalid("surface", "axis-unknown", "surface must be an access axis");
  }
  if (["admin", "self", "manager"].includes(value)) return value;
  if (/^permission:[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/.test(value)) return value;
  invalid("surface", "axis-unknown", "surface must be an access axis");
}

function localeKey(value: unknown): string {
  if (value === undefined) return "en";
  if (
    typeof value !== "string" ||
    value.length > 35 ||
    !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value)
  ) {
    invalid("locale", "bad-value-type", "locale must be a BCP-47-like key");
  }
  return value;
}

const labelOverridesSchema = z.record(
  z.string().min(1).max(35),
  z.record(z.string().min(1).max(160), z.string().trim().min(1).max(160)),
);
const putLabelsSchema = z.object({ overrides: labelOverridesSchema }).strict();

@Controller("studio")
export class StudioSurfaceController {
  constructor(
    @Inject(StudioEngineService) private readonly engine: StudioEngineService,
    @Inject(StudioLayoutService) private readonly layout: StudioLayoutService,
  ) {}

  @RequiresPermissions("studio:read")
  @Get("registry")
  registry(@Req() request: RequestWithId) {
    return envelope(request, registryPalette());
  }

  /* §10.2 + the §9.1 amendment: the resolve routes are authenticated-only,
   * never `studio:read`-gated — every employee's chrome and host forms
   * consume them at session paint. The protection is the engine's §7.4
   * per-caller born-filtering (menu items/widgets/form fields the caller's
   * permissions, modules, or access axes exclude are ABSENT from the
   * descriptor), not the route gate: a gated route only decided whether
   * ordinary staff saw tenant configuration at all. */
  @Get("resolve/form")
  resolveForm(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: Record<string, unknown>,
    @Req() request: RequestWithId,
  ) {
    const target = closedMember(
      query["target"],
      FORM_TARGETS,
      "target",
      "bad-value-type",
    );
    const surface = surfaceAxis(query["surface"]);
    const locale = localeKey(query["locale"]);
    return this.engine
      .resolveForm(target as never, surface, { principal, locale })
      .then((data) => envelope(request, data));
  }

  @Get("resolve/menu")
  async resolveMenu(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.engine.resolveMenu(MENU_TARGETS[0], { principal }),
    );
  }

  @Get("resolve/dashboard")
  async resolveDashboard(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: Record<string, unknown>,
    @Req() request: RequestWithId,
  ) {
    const key = closedMember(
      query["key"] ?? DASHBOARD_TARGETS[0],
      DASHBOARD_TARGETS,
      "key",
      "bad-value-type",
    );
    return envelope(
      request,
      await this.engine.resolveDashboard(key, { principal }),
    );
  }

  @Get("resolve/theme")
  async resolveTheme(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.engine.resolveTheme({ principal }));
  }

  @Get("resolve/layout")
  async resolveLayout(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.engine.resolveLayout({ principal }));
  }

  @RequiresPermissions("studio:read")
  @Get("layout")
  async getLayout(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.layout.get(principal));
  }

  @RequiresPermissions("studio:write")
  @Put("layout")
  async putLayout(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      invalid("layout", "layout-unknown", "layout must be a LAYOUTS member");
    }
    const keys = Object.keys(body);
    const value = (body as Record<string, unknown>)["layout"];
    if (
      keys.length !== 1 ||
      keys[0] !== "layout" ||
      typeof value !== "string" ||
      !(LAYOUTS as readonly string[]).includes(value)
    ) {
      invalid("layout", "layout-unknown", "layout must be a LAYOUTS member");
    }
    return envelope(
      request,
      await this.layout.put(
        value as (typeof LAYOUTS)[number],
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:read")
  @Get("labels")
  async getLabels(@Req() request: RequestWithId) {
    return envelope(request, await this.layout.getLabels());
  }

  /* The override surface for the `02` §8 label seam. The value is one
   * TenantSetting JSON document keyed by locale, then label key — never
   * per-label columns or executable config. */
  @RequiresPermissions("studio:write")
  @Put("labels")
  async putLabels(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const parsed = putLabelsSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw studioValidationFailed(zodIssuesToStudio(parsed.error.issues));
    }
    return envelope(
      request,
      await this.layout.putLabels(
        parsed.data.overrides,
        principal,
        meta(request),
      ),
    );
  }
}
