import { createHmac } from "node:crypto";
import { EventEmitter } from "node:events";
import https from "node:https";

import { describe, expect, it } from "vitest";

import type { ResolvedAddress } from "./ssrf.js";
import {
  SecureWebhookTransport,
  signWebhookBody,
  webhookBackoffMs,
  WEBHOOK_MAX_ATTEMPTS,
} from "./webhook-transport.js";

/** The controlled receiver fixture: it verifies the signature over the exact
 *  bytes received, never a reserialized JSON projection. */
function receiverAccepts(input: {
  secret: string;
  timestamp: string;
  rawBody: Buffer;
  signature: string;
}): boolean {
  const expected = `sha256=${createHmac("sha256", input.secret)
    .update(`${input.timestamp}.`, "utf8")
    .update(input.rawBody)
    .digest("hex")}`;
  return expected === input.signature;
}

describe("webhook delivery signature contract", () => {
  it("signs <timestamp>.<raw-body> and the receiver fixture verifies it", () => {
    const rawBody = Buffer.from(
      JSON.stringify({
        id: "event-1",
        type: "leave.approved",
        occurredAt: "2026-01-01T00:00:00.000Z",
        tenantId: "tenant-1",
        payload: { nested: true, unicode: "ශ්‍රී" },
      }),
      "utf8",
    );
    const signature = signWebhookBody("receiver-secret", "1735689600", rawBody);
    expect(signature).toMatch(/^sha256=[0-9a-f]{64}$/);
    expect(
      receiverAccepts({
        secret: "receiver-secret",
        timestamp: "1735689600",
        rawBody,
        signature,
      }),
    ).toBe(true);
  });

  it("a tampered body fails receiver verification", () => {
    const rawBody = Buffer.from('{"amount":100}', "utf8");
    const signature = signWebhookBody("receiver-secret", "100", rawBody);
    const tampered = Buffer.from('{"amount":101}', "utf8");
    expect(
      receiverAccepts({
        secret: "receiver-secret",
        timestamp: "100",
        rawBody: tampered,
        signature,
      }),
    ).toBe(false);
  });
});

describe("webhook retry backoff math", () => {
  it("is 30s, doubling, capped at 30 minutes, for at most 10 attempts", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(webhookBackoffMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 480_000, 960_000, 1_800_000, 1_800_000,
      1_800_000, 1_800_000,
    ]);
    expect(WEBHOOK_MAX_ATTEMPTS).toBe(10);
    expect(() => webhookBackoffMs(0)).toThrow();
  });
});

// ── settlement guards ────────────────────────────────────────────────
// Every terminal path of the request MUST settle `post`: an unsettled
// promise parks the sequential delivery sweep (CWE-835). These fixtures
// stand in for real Node client events — the 101/`upgrade` stall was
// reproduced against a live server: 'upgrade' + 'close' fire but neither
// 'response' nor 'error' ever does, and the deadline's destroy is a no-op
// on the already-detached request.

const publicAddress: ResolvedAddress = {
  address: "93.184.216.34",
  family: 4,
};

type FakeRequest = EventEmitter & {
  setTimeout: (ms: number, cb?: () => void) => FakeRequest;
  end: () => FakeRequest;
  destroy: (error?: Error) => FakeRequest;
};

function stubbedRequest(
  onEnd: (request: FakeRequest) => void,
): typeof https.request {
  return (() => {
    const request = new EventEmitter() as FakeRequest;
    request.setTimeout = () => request;
    request.destroy = (error) => {
      if (error !== undefined) request.emit("error", error);
      request.emit("close");
      return request;
    };
    request.end = () => {
      queueMicrotask(() => onEnd(request));
      return request;
    };
    return request;
  }) as unknown as typeof https.request;
}

function post(
  requestFn: typeof https.request,
  timeoutMs = 50,
): Promise<{ status: number }> {
  return new SecureWebhookTransport(
    async () => [publicAddress],
    requestFn,
  ).post({
    url: "https://hooks.example.com/hook",
    rawBody: Buffer.from("{}", "utf8"),
    headers: {},
    timeoutMs,
  });
}

describe("webhook transport settlement guards", () => {
  it("settles an HTTP 101 upgrade as a failed attempt instead of hanging", async () => {
    let socketDestroyed = false;
    const requestFn = stubbedRequest((request) => {
      request.emit(
        "upgrade",
        {},
        {
          destroy: () => {
            socketDestroyed = true;
          },
        },
        Buffer.alloc(0),
      );
    });
    await expect(post(requestFn)).rejects.toThrow(/upgrade/i);
    expect(socketDestroyed).toBe(true);
  });

  it("settles a connection closed before the response completes", async () => {
    const requestFn = stubbedRequest((request) => request.emit("close"));
    await expect(post(requestFn)).rejects.toThrow(/closed before/i);
  });

  it("settles via the hard deadline when the endpoint never responds", async () => {
    const requestFn = stubbedRequest(() => {});
    await expect(post(requestFn, 20)).rejects.toThrow(/timed out/i);
  });
});
