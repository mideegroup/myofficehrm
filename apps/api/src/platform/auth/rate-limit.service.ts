import { Inject, Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { Env } from "../../shared/config/env.schema.js";

/**
 * Auth-endpoint rate limiting (`08` §4): an in-process fixed-window
 * counter keyed on `route × client-ip`. Deliberately simple — the
 * Phase-1 surface is a single api process (self-host = one instance;
 * SaaS sits behind an edge limiter regardless), so per-process memory
 * is honest. When horizontal scaling lands, this service is the seam
 * to swap for a shared store (the call site never changes).
 *
 * Applied to the credential-bearing routes: login, refresh,
 * password-reset request/consume, invite-accept, mfa-verify — the
 * places an attacker can stuff credentials or tokens. Limits come from
 * `AUTH_RATE_LIMIT_MAX` / `AUTH_RATE_LIMIT_WINDOW_SECONDS` (defaults
 * 10/minute).
 */
interface Bucket {
  count: number;
  resetAt: number;
}

@Injectable()
export class AuthRateLimitService {
  private readonly logger = new Logger(AuthRateLimitService.name);
  private readonly buckets = new Map<string, Bucket>();
  private readonly max: number;
  private readonly windowMs: number;
  private sweeps = 0;

  constructor(
    @Inject(ConfigService)
    config: ConfigService<Env, true>,
  ) {
    this.max = config.get("AUTH_RATE_LIMIT_MAX", { infer: true });
    this.windowMs =
      config.get("AUTH_RATE_LIMIT_WINDOW_SECONDS", { infer: true }) * 1000;
  }

  /**
   * Consumes one hit for `key`. Returns the seconds until the window
   * resets when the limit is exceeded, `undefined` when allowed.
   */
  hit(key: string, now = Date.now()): number | undefined {
    // Opportunistic sweep — bounded work, no timer needed.
    if (++this.sweeps % 64 === 0) this.sweep(now);

    const bucket = this.buckets.get(key);
    if (bucket === undefined || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + this.windowMs });
      return undefined;
    }
    bucket.count += 1;
    if (bucket.count <= this.max) return undefined;
    this.logger.warn(`auth rate limit exceeded — ${key}`);
    return Math.ceil((bucket.resetAt - now) / 1000);
  }

  /** Test seam — resets all counters without waiting out the window. */
  reset(): void {
    this.buckets.clear();
  }

  private sweep(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}
