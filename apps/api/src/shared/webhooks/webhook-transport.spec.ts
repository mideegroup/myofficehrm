import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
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
