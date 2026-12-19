import {
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { TenantId } from "@myofficehrm/types";

import type { Env } from "../config/env.schema.js";
import type { TenantContextValue } from "./tenant-context.js";
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
  type TenantRecord,
} from "./tenant-directory.js";

export const TENANT_UNRESOLVED_CODE = "TENANT_UNRESOLVED" as const;

/**
 * Canon-envelope error for an unresolvable tenant (spec 13 §5) — fail
 * closed: no request runs tenant-scoped work without a resolved context.
 */
export class TenantUnresolvedError extends HttpException {
  constructor() {
    super(
      {
        code: TENANT_UNRESOLVED_CODE,
        message: "Tenant could not be resolved for this request",
      },
      HttpStatus.NOT_FOUND,
    );
  }
}

const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** `acme.example.com:3000` → `acme.example.com`; `[::1]:3000` → `::1`. */
function normalizeHost(host: string): string {
  const withoutPort = host.replace(/:\d+$/, "");
  return withoutPort.replace(/^\[|\]$/g, "").toLowerCase();
}

function parseHostMap(raw: string | undefined): Record<string, string> {
  if (raw === undefined || raw.trim() === "") return {};
  const parsed: unknown = JSON.parse(raw); // malformed → boot-time throw
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(
      "TENANT_HOST_MAP must be a JSON object mapping host → tenant slug",
    );
  }
  const map: Record<string, string> = {};
  for (const [host, slug] of Object.entries(parsed)) {
    if (typeof slug !== "string" || !SLUG_PATTERN.test(slug)) {
      throw new Error(
        `TENANT_HOST_MAP: "${host}" maps to invalid slug ${JSON.stringify(slug)}`,
      );
    }
    map[normalizeHost(host)] = slug;
  }
  return map;
}

/**
 * Server-side tenant resolution (spec 02 §4, `00` §3 — NEVER
 * browser-supplied tenant ids; adr/0004 records the design).
 *
 * Sources in precedence order, matching the `adr/0007` isolation tiers:
 *   1. `TENANT_FIXED_ID` — self-hosted single-tenant deployment; the
 *      tenant is a deployment constant, but the catalog row is re-read
 *      and re-verified `active` on every request — a suspended tenant
 *      stops resolving immediately (spec 14 §2 suspension-blocks-auth;
 *      spec 07 §3 stale-cache coverage). Deliberately NOT cached: a
 *      memoized context would serve a suspended tenant forever, and
 *      any cache short of re-validating `status` per request keeps the
 *      same defect. One indexed catalog read per request — trivial at
 *      self-host scale.
 *   2. `TENANT_HOST_MAP` — configured host → slug map.
 *   3. `TENANT_BASE_DOMAIN` subdomain — SaaS addressing (F13):
 *      `<slug>.<base>` → slug. Parsing is deliberately minimal — no
 *      wildcard DNS exists yet.
 *
 * A resolution candidate only yields context when the catalog `tenants`
 * read (via `TENANT_DIRECTORY` — implemented in `catalog/` over the
 * platform executor) returns an `active` row. Provisioning/suspended/
 * deleting/missing tenants all fail closed as `TENANT_UNRESOLVED`.
 *
 * adr/0008 adds the second source class: the `tid` of a verified
 * tenant-audience token ({@link resolveTokenTenant}) — the hosted
 * single-origin path. The middleware combines both: host and token must
 * agree when both resolve.
 */
@Injectable()
export class TenantResolver {
  private readonly logger = new Logger(TenantResolver.name);
  private readonly fixedTenantId: TenantId | undefined;
  private readonly hostMap: Record<string, string>;
  private readonly baseDomain: string | undefined;

  constructor(
    @Inject(ConfigService)
    private readonly config: ConfigService<Env, true>,
    @Inject(TENANT_DIRECTORY) private readonly directory: TenantDirectory,
  ) {
    const fixed = this.config.get("TENANT_FIXED_ID", { infer: true });
    this.fixedTenantId = fixed === undefined ? undefined : (fixed as TenantId);
    this.hostMap = parseHostMap(
      this.config.get("TENANT_HOST_MAP", { infer: true }),
    );
    this.baseDomain = this.config
      .get("TENANT_BASE_DOMAIN", { infer: true })
      ?.replace(/^\./, "")
      .toLowerCase();
  }

  /** Host-config resolution, fail-closed: throws when no host source
   *  yields an active tenant. */
  async resolve(host: string | undefined): Promise<TenantContextValue> {
    const outcome = await this.resolveHost(host);
    if (outcome.status === "resolved") return outcome.value;
    throw new TenantUnresolvedError();
  }

  /**
   * Host-config resolution WITHOUT throwing (adr/0008): `none` = no host
   * source configured/matched (single-origin hosted — the tenant token is
   * the source); `unresolved` = a host source matched but its tenant is
   * missing or not `active` (tenant routes must fail closed); `resolved`
   * = an active tenant.
   */
  async resolveHost(
    host: string | undefined,
  ): Promise<
    | { status: "none" }
    | { status: "unresolved" }
    | { status: "resolved"; value: TenantContextValue }
  > {
    if (this.fixedTenantId !== undefined) {
      return this.toOutcome(
        await this.resolveRecord(
          () => this.directory.findTenantById(this.fixedTenantId!),
          "fixed",
        ),
      );
    }

    if (host !== undefined) {
      const normalized = normalizeHost(host);
      const mapped = this.hostMap[normalized];
      if (mapped !== undefined) {
        return this.toOutcome(
          await this.resolveRecord(
            () => this.directory.findTenantBySlug(mapped),
            "host-map",
          ),
        );
      }
      const slug = this.subdomainSlug(normalized);
      if (slug !== undefined) {
        return this.toOutcome(
          await this.resolveRecord(
            () => this.directory.findTenantBySlug(slug),
            "subdomain",
          ),
        );
      }
    }
    return { status: "none" };
  }

  /**
   * The `tid` of a VERIFIED tenant-audience access token (adr/0008) →
   * context, when that tenant is still `active`. The caller has already
   * verified the token's signature, expiry and audience.
   */
  async resolveTokenTenant(
    tenantId: string,
  ): Promise<TenantContextValue | undefined> {
    return this.resolveRecord(
      () => this.directory.findTenantById(tenantId as TenantId),
      "token",
    );
  }

  private toOutcome(
    value: TenantContextValue | undefined,
  ):
    | { status: "unresolved" }
    | { status: "resolved"; value: TenantContextValue } {
    return value === undefined
      ? { status: "unresolved" }
      : { status: "resolved", value };
  }

  private subdomainSlug(normalizedHost: string): string | undefined {
    if (this.baseDomain === undefined) return undefined;
    const suffix = `.${this.baseDomain}`;
    if (!normalizedHost.endsWith(suffix)) return undefined;
    const slug = normalizedHost.slice(0, -suffix.length);
    return SLUG_PATTERN.test(slug) ? slug : undefined;
  }

  private async resolveRecord(
    read: () => Promise<TenantRecord | undefined>,
    source: TenantContextValue["source"],
  ): Promise<TenantContextValue | undefined> {
    const record = await read();
    if (record === undefined || record.status !== "active") {
      this.logger.warn(
        `tenant resolution (${source}) yielded no active tenant`,
      );
      return undefined;
    }
    return {
      tenantId: record.id,
      slug: record.slug,
      name: record.name,
      isolationTier: record.isolationTier,
      dbClusterKey: record.dbClusterKey,
      source,
    };
  }
}
