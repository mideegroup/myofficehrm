import { describe, expect, it } from "vitest";

import { PLATFORM_SCOPE_KEY, PUBLIC_ROUTE_KEY } from "./auth/decorators.js";
import { HealthController } from "./health.controller.js";
import type { RequestWithId } from "./request-id/request-id.interceptor.js";

describe("HealthController", () => {
  it("returns the success envelope with service name + requestId", () => {
    const controller = new HealthController();
    const request = { requestId: "req-42" } as RequestWithId;

    expect(controller.health(request)).toEqual({
      data: { service: "@myofficehrm/api", status: "ok" },
      requestId: "req-42",
    });
  });

  it("is public platform scope so pre-provisioning liveness needs no tenant", () => {
    expect(Reflect.getMetadata(PLATFORM_SCOPE_KEY, HealthController)).toBe(
      true,
    );
    expect(
      Reflect.getMetadata(PUBLIC_ROUTE_KEY, HealthController.prototype.health),
    ).toBe(true);
  });
});
