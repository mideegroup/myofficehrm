import { createHmac } from "node:crypto";
import https from "node:https";
import type { LookupFunction } from "node:net";

import {
  assertPublicIpAddress,
  defaultWebhookDnsResolver,
  parsePublicWebhookUrl,
  WebhookSsrfError,
  type ResolvedAddress,
  type WebhookDnsResolver,
} from "./ssrf.js";

/**
 * workflow-reporting §16.2/§16.3 — signing + transmission primitives. The
 * signature input is the exact raw body buffer placed on the wire; callers
 * serialize once and never sign a re-serialized projection.
 */

export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_MAX_ATTEMPTS = 10;
export const WEBHOOK_BACKOFF_BASE_MS = 30_000;
export const WEBHOOK_BACKOFF_CAP_MS = 30 * 60_000;

export function webhookBackoffMs(attempt: number): number {
  if (!Number.isInteger(attempt) || attempt < 1) {
    throw new Error("attempt must be a positive integer");
  }
  const exponential = WEBHOOK_BACKOFF_BASE_MS * 2 ** (attempt - 1);
  return Math.min(exponential, WEBHOOK_BACKOFF_CAP_MS);
}

export function signWebhookBody(
  secret: string,
  timestamp: string,
  rawBody: Buffer,
): string {
  const hmac = createHmac("sha256", secret);
  hmac.update(timestamp, "utf8");
  hmac.update(".", "utf8");
  hmac.update(rawBody);
  return `sha256=${hmac.digest("hex")}`;
}

export interface WebhookPostInput {
  url: string;
  rawBody: Buffer;
  headers: Record<string, string>;
  timeoutMs?: number;
}

export interface WebhookPostResult {
  status: number;
}

export interface WebhookTransport {
  post(input: WebhookPostInput): Promise<WebhookPostResult>;
}

function dedupeAddresses(
  addresses: readonly ResolvedAddress[],
): ResolvedAddress[] {
  const unique = new Map<string, ResolvedAddress>();
  for (const address of addresses) {
    unique.set(`${address.family}:${address.address}`, address);
  }
  return [...unique.values()];
}

function ssrfLookupError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new WebhookSsrfError("webhook endpoint resolution failed");
}

/**
 * HTTPS transport with a validating connect-time resolver. Node itself never
 * follows redirects; this surface additionally classifies every non-2xx —
 * including any redirect status — as an unsuccessful delivery and never reads
 * `Location`. The custom `lookup` runs inside the connect attempt, validates
 * every resolved candidate, and returns only public addresses. That is the
 * TOCTOU guard: a name valid at subscription-write time but rebinding private
 * at transmission never reaches TCP connect.
 */
export class SecureWebhookTransport implements WebhookTransport {
  constructor(
    private readonly resolver: WebhookDnsResolver = defaultWebhookDnsResolver,
    private readonly requestFn: typeof https.request = https.request,
  ) {}

  private lookup(): LookupFunction {
    return (hostname, options, callback) => {
      this.resolver(hostname)
        .then((addresses) => {
          if (addresses.length === 0) {
            throw new WebhookSsrfError(
              "webhook endpoint host returned no addresses",
            );
          }
          for (const address of addresses) {
            assertPublicIpAddress(address.address);
          }
          const publicAddresses = dedupeAddresses(addresses);
          if (options.all === true) {
            callback(null, publicAddresses);
            return;
          }
          const first = publicAddresses[0];
          if (first === undefined) {
            throw new WebhookSsrfError(
              "webhook endpoint host returned no addresses",
            );
          }
          callback(null, first.address, first.family);
        })
        .catch((error: unknown) => {
          callback(ssrfLookupError(error), "", 0);
        });
    };
  }

  async post(input: WebhookPostInput): Promise<WebhookPostResult> {
    const parsed = parsePublicWebhookUrl(input.url);
    const timeoutMs = input.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
    return new Promise<WebhookPostResult>((resolve, reject) => {
      let settled = false;
      const finish = (error: Error | null, result?: WebhookPostResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        if (error !== null) reject(error);
        else resolve(result ?? { status: 0 });
      };
      // Hard TOTAL deadline — socket inactivity timeouts alone let a
      // slowly-dripping response hold the delivery open indefinitely.
      const deadline = setTimeout(() => {
        request.destroy(new Error("webhook delivery timed out"));
      }, timeoutMs);
      deadline.unref();
      const request = this.requestFn(
        {
          protocol: "https:",
          hostname: parsed.hostname,
          port: parsed.port,
          path: `${parsed.url.pathname}${parsed.url.search}`,
          method: "POST",
          agent: false,
          lookup: this.lookup(),
          rejectUnauthorized: true,
          headers: {
            ...input.headers,
            "content-type": "application/json",
            "content-length": input.rawBody.byteLength,
          },
        },
        (response) => {
          response.resume();
          response.on("end", () => {
            finish(null, { status: response.statusCode ?? 0 });
          });
          response.on("error", (error) => finish(error));
        },
      );
      request.setTimeout(timeoutMs, () => {
        request.destroy(new Error("webhook delivery timed out"));
      });
      request.on("error", (error) => finish(error));
      // A 101 detaches the socket before any 'response' event; with no
      // listener Node destroys it, and with a listener ownership moves
      // here — either way the request never emits 'response'/'error', so
      // settle explicitly and release the detached socket ourselves. An
      // upgrading endpoint is an ordinary failed attempt; an unsettled
      // promise would wedge the sequential job runner (CWE-835).
      request.on("upgrade", (_response, socket) => {
        socket.destroy();
        finish(new Error("webhook endpoint attempted a protocol upgrade"));
      });
      // The general stall guard: any terminal path that closes the
      // request without a completed response (hijacked socket, aborted
      // negotiation) settles as a failed attempt instead of parking the
      // sweep. `finish` is idempotent, so the post-response close after
      // a delivered result stays a no-op.
      request.on("close", () => {
        finish(
          new Error("webhook connection closed before a response completed"),
        );
      });
      request.end(input.rawBody);
    });
  }
}
