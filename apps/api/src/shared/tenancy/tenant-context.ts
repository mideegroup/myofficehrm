import { AsyncLocalStorage } from "node:async_hooks";

import type { TenantId } from "@myofficehrm/types";
import { Injectable } from "@nestjs/common";

/**
 * How the tenant context was established (adr/0004). `"job"` marks a
 * context re-established by a background job from its payload's
 * `tenant_id` (adr/0007 cond 11) — never from a request.
 */
export type TenantResolutionSource = "fixed" | "host-map" | "subdomain" | "job";

export interface TenantContextValue {
  tenantId: TenantId;
  slug?: string;
  /** Catalog `tenants.name` — set when resolution read the row; `job`
   *  contexts re-establish by id only, like `slug`. */
  name?: string;
  source: TenantResolutionSource;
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
