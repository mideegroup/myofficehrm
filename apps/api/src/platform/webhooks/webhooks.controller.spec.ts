import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type { RequestWithId } from "../../shared/request-id/request-id.interceptor.js";

import { WebhooksController } from "./webhooks.controller.js";

const REQUEST_ID = randomUUID();

function req(): RequestWithId {
  return {
    get: () => REQUEST_ID,
    headers: {},
    requestId: REQUEST_ID,
    ip: "127.0.0.1",
  } as unknown as RequestWithId;
}

function principal(): AuthPrincipal {
  return {
    userId: randomUUID() as UserId,
    tenantId: randomUUID() as TenantId,
    sessionId: randomUUID() as SessionId,
    permissions: new Set(["webhook:read", "webhook:write"]),
    roles: new Set(["tenant-admin"]),
  } as unknown as AuthPrincipal;
}

function subscriptionDetail(secret?: string) {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    subscription: {
      tenantId: randomUUID(),
      id: randomUUID(),
      url: "https://receiver.example/hook",
      secret: "dek1.ciphertext-never-wire",
      events: ["leave.approved"],
      active: true,
      idempotencyKey: null,
      idempotencyFingerprint: null,
      createdBy: null,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      purgedAt: null,
    },
    deliveryCounts: { pending: 1, delivered: 2, failed: 3, cancelled: 0 },
    ...(secret === undefined ? {} : { secret }),
  } as never;
}

function deliveryRow() {
  const now = new Date("2026-01-01T00:00:00.000Z");
  return {
    tenantId: randomUUID(),
    id: randomUUID(),
    webhookSubscriptionId: randomUUID(),
    outboxEventId: randomUUID(),
    status: "failed",
    attempts: 10,
    nextAttemptAt: null,
    responseStatus: 500,
    lastError: "webhook endpoint returned HTTP 500",
    deliveredAt: null,
    createdBy: null,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    purgedAt: null,
  } as never;
}

describe("WebhooksController wire mapping", () => {
  it("list/detail omit ciphertext and plaintext secrets while carrying counters", async () => {
    const detail = subscriptionDetail();
    const controller = new WebhooksController({
      list: async () => ({ items: [detail], nextCursor: null }),
    } as never);
    const res = await controller.listSubscriptions(principal(), {}, req());
    expect(res.requestId).toBe(REQUEST_ID);
    const item = (res.data as { items: Record<string, unknown>[] }).items[0]!;
    expect(item["deliveryCounts"]).toEqual({
      pending: 1,
      delivered: 2,
      failed: 3,
      cancelled: 0,
    });
    expect(item).not.toHaveProperty("secret");
    expect(JSON.stringify(item)).not.toContain("dek1.ciphertext");
    expect(item["createdAt"]).toBe("2026-01-01T00:00:00.000Z");
  });

  it("create exposes the plaintext exactly on the mint edge", async () => {
    const controller = new WebhooksController({
      create: async () => subscriptionDetail("plaintext-once"),
    } as never);
    const res = await controller.createSubscription(
      principal(),
      { url: "https://receiver.example/hook", events: ["leave.approved"] },
      undefined,
      req(),
    );
    expect((res.data as Record<string, unknown>)["secret"]).toBe(
      "plaintext-once",
    );
    expect(JSON.stringify(res.data)).not.toContain("dek1.ciphertext");
  });

  it("delivery detail honestly serializes terminal failure fields", async () => {
    const row = deliveryRow() as { id: string };
    const controller = new WebhooksController({
      getDelivery: async () => row,
    } as never);
    const res = await controller.getDelivery(row.id, req());
    expect(res.data).toMatchObject({
      status: "failed",
      attempts: 10,
      responseStatus: 500,
      lastError: "webhook endpoint returned HTTP 500",
      nextAttemptAt: null,
      deliveredAt: null,
    });
  });

  it("a non-uuid subscription id answers VALIDATION_FAILED before service invocation", async () => {
    let called = false;
    const controller = new WebhooksController({
      get: async () => {
        called = true;
        return subscriptionDetail();
      },
    } as never);
    await expect(
      controller.getSubscription("not-a-uuid", req()),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "VALIDATION_FAILED" }),
    });
    expect(called).toBe(false);
  });
});
