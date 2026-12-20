import { AsyncLocalStorage } from "node:async_hooks";

import type { TenantId } from "@myofficehrm/types";
import { Injectable } from "@nestjs/common";

/**
 * How the tenant context was established (adr/0004 as amended by
 * adr/0008). `"token"` marks the `tid` of a verified tenant-audience
 * access token (minted by `select-tenant` after the authoritative
 * membership check — the single-origin hosted source). `"job"` marks a
 * context re-established by a background job from its payload's
 * `tenant_id` (adr/0007 cond 11) — never from a request.
 */
export type TenantResolutionSource =
  "fixed" | "host-map" | "subdomain" | "token" | "job";

/** Request flag the resolution middleware sets when a host source
 *  matched (or a token named a tenant) that is not `active` — tenant
 *  routes fail closed as TENANT_UNRESOLVED (the guard reads it). */
export const TENANT_RESOLUTION_FAILED = Symbol.for("mohr.tenantUnresolved");

export interface TenantContextValue {
  tenantId: TenantId;
  slug?: string;
  /** Catalog `tenants.name` — set when resolution read the row; `job`
   *  contexts re-establish by id only, like `slug`. */
  name?: string;
  /** Catalog placement metadata — set when resolution read the row. Sparse
   *  job/test contexts may carry only `tenantId`; placement resolution then
   *  falls back to `TENANT_DIRECTORY` rather than assuming `default`. */
  isolationTier?: string;
  dbClusterKey?: string;
  source: TenantResolutionSource;
}

/**
 * The tenant a HOST source binds platform-scoped selection/picker surfaces
 * to, or `undefined` on the neutral token-resolved origin (and in jobs).
 * `token`/`job` contexts are not host constraints: SaaS selection must still
 * offer every usable membership on its neutral origin.
 */
export function hostBoundTenantId(
  value: TenantContextValue | undefined,
): TenantId | undefined {
  if (
    value === undefined ||
    value.source === "token" ||
    value.source === "job"
  ) {
    return undefined;
  }
  return value.tenantId;
}

/** Raised when tenant-scoped work runs with no resolved context. */
export class TenantContextUnavailableError extends Error {
  constructor() {
    super(
      "no tenant context — the request was not tenant-resolved and no " +
        "job re-established one",
    );
    this.name = "TenantContextUnavailableError";
  }
}

/**
 * Request-scoped `tenant_id` context, AsyncLocalStorage-backed
 * (adr/0004 — chosen over `Scope.REQUEST` DI so background jobs can
 * re-establish the same context without an HTTP request, adr/0007
 * cond 11).
 *
 * The middleware `run()`s the resolved context around the rest of the
 * pipeline, so `get()` inside it is per-request even when requests
 * interleave on the same event loop — no tenant_id can leak across
 * requests through a reused store. Jobs call `run()` themselves before
 * data access; repositories call `require()`/`get()`.
 */
@Injectable()
export class TenantContext {
  private readonly als = new AsyncLocalStorage<TenantContextValue>();

  run<T>(value: TenantContextValue, fn: () => T): T {
    return this.als.run(value, fn);
  }

  get(): TenantContextValue | undefined {
    return this.als.getStore();
  }

  require(): TenantContextValue {
    const value = this.get();
    if (value === undefined) {
      throw new TenantContextUnavailableError();
    }
    return value;
  }
}
