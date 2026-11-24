import { Injectable, Logger } from "@nestjs/common";

/**
 * Setup-endpoint rate limiting (P1-T5) — the same in-process
 * fixed-window shape as `AuthRateLimitService` (P1-T4): the unauthed
 * first-run surface needs its own limiter (`catalog/` cannot reach
 * `platform/`), keyed `route × client-ip`, defaults 10/minute. Swap seam
 * + honesty caveats are identical — single api process now, shared
 * store when horizontal scaling lands.
 */
interface Bucket {
  count: number;
  resetAt: number;
}

const WINDOW_MS = 60_000;
const MAX_HITS = 10;

@Injectable()
export class SetupRateLimitService {
  private readonly logger = new Logger(SetupRateLimitService.name);
  private readonly buckets = new Map<string, Bucket>();
  private sweeps = 0;

  /**
   * Consumes one hit for `key`. Returns the seconds until the window
   * resets when the limit is exceeded, `undefined` when allowed.
   */
  hit(key: string, now = Date.now()): number | undefined {
    if (++this.sweeps % 64 === 0) this.sweep(now);

    const bucket = this.buckets.get(key);
    if (bucket === undefined || bucket.resetAt <= now) {
      this.buckets.set(key, { count: 1, resetAt: now + WINDOW_MS });
      return undefined;
    }
    bucket.count += 1;
    if (bucket.count <= MAX_HITS) return undefined;
    this.logger.warn(`setup rate limit exceeded — ${key}`);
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
