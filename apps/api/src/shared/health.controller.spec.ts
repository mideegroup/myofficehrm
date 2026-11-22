import { describe, expect, it } from "vitest";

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
});
