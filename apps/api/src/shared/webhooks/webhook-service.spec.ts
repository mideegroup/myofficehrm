import { createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { BusinessTx } from "../db/tenant-executor.js";
import { WebhookService } from "./webhook.service.js";
import type { WebhookPostInput } from "./webhook-transport.js";

function signatureFor(
  secret: string,
  timestamp: string,
  rawBody: Buffer,
): string {
  const hmac = createHmac("sha256", secret);
  hmac.update(`${timestamp}.`, "utf8");
  hmac.update(rawBody);
  return `sha256=${hmac.digest("hex")}`;
}

function row(overrides: Record<string, unknown>) {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    tenantId: "tenant-1",
    createdAt: now,
    updatedAt: now,
    createdBy: null,
    deletedAt: null,
    purgedAt: null,
    ...overrides,
  } as never;
}

function harness(initialAttempts = 0) {
  const delivery = row({
    id: "delivery-1",
    webhookSubscriptionId: "subscription-1",
    outboxEventId: "event-1",
    status: "pending",
    attempts: initialAttempts,
    nextAttemptAt: null,
    responseStatus: null,
    lastError: null,
    deliveredAt: null,
  }) as {
    status: string;
    attempts: number;
    nextAttemptAt: Date | null;
    responseStatus: number | null;
    lastError: string | null;
    deliveredAt: Date | null;
    id: string;
  };
  const subscription = row({
    id: "subscription-1",
    url: "https://receiver.example/hook",
    secret: "cipher-1",
    events: ["leave.approved"],
    active: true,
  }) as { secret: string };
  const event = row({
    id: "event-1",
    type: "leave.approved",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    payload: { leaveRequestId: "leave-1" },
  });
  const posts: WebhookPostInput[] = [];
  const audits: { action: string; newValues?: unknown }[] = [];
  const secrets = new Map([
    ["cipher-1", "secret-1"],
    ["cipher-2", "secret-2"],
  ]);
  const transport = {
    result: { status: 200 },
    throwError: undefined as Error | undefined,
    async post(input: WebhookPostInput) {
      posts.push(input);
      if (this.throwError !== undefined) throw this.throwError;
      return this.result;
    },
  };
  const repo = {
    claimDueDeliveries: async () => [delivery],
    listDeliveryWorkItems: async () => [{ delivery, subscription }],
    findDelivery: async () => delivery,
    findSubscriptionForTenant: async () => subscription,
    findOutboxEvent: async () => event,
    decryptSecret: async (_tenant: string, ciphertext: string) =>
      secrets.get(ciphertext) ?? "unknown-secret",
    markDelivered: async (
      _tx: BusinessTx,
      _tenant: string,
      _id: string,
      responseStatus: number,
      at: Date,
    ) => {
      delivery.status = "delivered";
      delivery.attempts += 1;
      delivery.responseStatus = responseStatus;
      delivery.lastError = null;
      delivery.nextAttemptAt = null;
      delivery.deliveredAt = at;
      return delivery;
    },
    markAttemptFailed: async (
      _tx: BusinessTx,
      _tenant: string,
      _id: string,
      input: {
        responseStatus?: number | null | undefined;
        lastError: string;
        nextAttemptAt: Date | null;
        terminal: boolean;
      },
    ) => {
      delivery.status = input.terminal ? "failed" : "pending";
      delivery.attempts += 1;
      delivery.responseStatus = input.responseStatus ?? null;
      delivery.lastError = input.lastError;
      delivery.nextAttemptAt = input.nextAttemptAt;
      return delivery;
    },
  };
  const audit = {
    append: async (_tx: unknown, _tenant: string, entry: never) => {
      audits.push(entry as never);
      return {};
    },
  };
  const context = { require: () => ({ tenantId: "tenant-1" }) };
  const service = new WebhookService(
    repo as never,
    audit as never,
    context as never,
    { registerHandler: () => {} } as never,
  );
  (service as unknown as { transport: typeof transport }).transport = transport;
  const ctx = {
    tenantId: "tenant-1",
    heartbeat: async () => {},
    withTx: async <T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> =>
      fn({} as BusinessTx),
  };
  return {
    service,
    ctx,
    delivery,
    subscription,
    posts,
    audits,
    transport,
  };
}

describe("WebhookService delivery worker", () => {
  it("2xx marks delivered and increments exactly one attempt", async () => {
    const h = harness();
    await h.service.deliverDue(h.ctx);
    expect(h.delivery.status).toBe("delivered");
    expect(h.delivery.attempts).toBe(1);
    expect(h.delivery.responseStatus).toBe(200);
    expect(h.delivery.deliveredAt).not.toBeNull();
    expect(h.audits).toHaveLength(0); // successful delivery audit IS the row
  });

  it("non-2xx retries on the 30s first backoff and audits webhook.delivery.failed", async () => {
    const h = harness();
    h.transport.result = { status: 500 };
    const before = Date.now();
    await h.service.deliverDue(h.ctx);
    expect(h.delivery.status).toBe("pending");
    expect(h.delivery.attempts).toBe(1);
    expect(h.delivery.responseStatus).toBe(500);
    const delay = (h.delivery.nextAttemptAt?.getTime() ?? 0) - before;
    expect(delay).toBeGreaterThanOrEqual(29_000);
    expect(delay).toBeLessThanOrEqual(31_000);
    expect(h.audits.map((a) => a.action)).toEqual(["webhook.delivery.failed"]);
  });

  it("network errors retry and the tenth failure is terminal/exhausted", async () => {
    const h = harness(9);
    h.transport.throwError = new Error("connect reset");
    await h.service.deliverDue(h.ctx);
    expect(h.delivery.status).toBe("failed");
    expect(h.delivery.attempts).toBe(10);
    expect(h.delivery.nextAttemptAt).toBeNull();
    expect(h.delivery.lastError).toContain("connect reset");
    expect(h.audits.map((a) => a.action)).toEqual([
      "webhook.delivery.exhausted",
    ]);
  });

  it("rotation is immediate: a later pending attempt signs with the new secret", async () => {
    const h = harness();
    await h.service.deliverDue(h.ctx);
    const first = h.posts[0]!;
    expect(first.headers["X-MyOfficeHRM-Signature"]).toBe(
      signatureFor(
        "secret-1",
        first.headers["X-MyOfficeHRM-Timestamp"]!,
        first.rawBody,
      ),
    );

    h.subscription.secret = "cipher-2";
    h.delivery.status = "pending";
    h.delivery.attempts = 0;
    h.delivery.deliveredAt = null;
    await h.service.deliverDue(h.ctx);
    const second = h.posts[1]!;
    expect(second.headers["X-MyOfficeHRM-Signature"]).toBe(
      signatureFor(
        "secret-2",
        second.headers["X-MyOfficeHRM-Timestamp"]!,
        second.rawBody,
      ),
    );
    expect(second.headers["X-MyOfficeHRM-Signature"]).not.toBe(
      signatureFor(
        "secret-1",
        second.headers["X-MyOfficeHRM-Timestamp"]!,
        second.rawBody,
      ),
    );
  });

  it("redirect status is a failed attempt, never a followed request", async () => {
    const h = harness();
    h.transport.result = { status: 302 };
    await h.service.deliverDue(h.ctx);
    expect(h.posts).toHaveLength(1);
    expect(h.delivery.status).toBe("pending");
    expect(h.delivery.responseStatus).toBe(302);
    expect(h.delivery.lastError).toContain("HTTP 302");
  });
});
