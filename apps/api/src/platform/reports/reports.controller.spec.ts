import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type { RequestWithId } from "../../shared/request-id/request-id.interceptor.js";

import { ReportsController } from "./reports.controller.js";
import { executionWire } from "./reports.dto.js";

/**
 * The report surface's wire-mapping unit spec — non-DB by design (the
 * workflows controller spec is the precedent): the uuid gate answers
 * canon `VALIDATION_FAILED` for a bad id (never a leaked row), rows
 * serialize dates → ISO strings, the envelope is `{data,requestId}`,
 * the query wire emits §15.2's exact shape (nextCursor null when the
 * page is exhausted — never absent), and service errors propagate
 * verbatim. Authorization and execution semantics are covered where
 * they live — the DB-gated integration spec.
 */

const REQUEST_ID = randomUUID();

function req(): RequestWithId {
  return {
    get: () => REQUEST_ID,
    headers: {},
    requestId: REQUEST_ID,
    ip: "127.0.0.1",
  } as unknown as RequestWithId;
}

function principal(permissions: readonly string[] = []): AuthPrincipal {
  return {
    userId: randomUUID() as UserId,
    tenantId: randomUUID() as TenantId,
    sessionId: randomUUID() as SessionId,
    permissions: new Set(permissions),
    roles: new Set(["admin"]),
  } as unknown as AuthPrincipal;
}

function controllerWith(services: {
  reports?: Record<string, unknown>;
  admin?: Record<string, unknown>;
}): ReportsController {
  return new ReportsController(
    services.reports as never,
    services.admin as never,
  );
}

const EXECUTION_ROW = {
  id: randomUUID(),
  reportDefinitionId: randomUUID(),
  reportVersion: 2,
  requestedBy: randomUUID(),
  format: "csv",
  status: "completed",
  rowCount: 42,
  byteSize: 1337,
  errorCode: null,
  errorMessage: null,
  idempotencyKey: null,
  createdAt: new Date("2026-12-01T10:00:00.000Z"),
  startedAt: new Date("2026-12-01T10:00:01.000Z"),
  completedAt: new Date("2026-12-01T10:00:05.000Z"),
};

describe("ReportsController wire mapping", () => {
  it("GET execution serializes the row with ISO dates inside the envelope", async () => {
    const controller = controllerWith({
      reports: { getExecution: async () => EXECUTION_ROW },
    });
    const res = await controller.getExecution(
      principal(),
      EXECUTION_ROW.id,
      req(),
    );
    expect(res.requestId).toBe(REQUEST_ID);
    expect(res.data).toEqual({
      id: EXECUTION_ROW.id,
      reportDefinitionId: EXECUTION_ROW.reportDefinitionId,
      reportVersion: 2,
      requestedBy: EXECUTION_ROW.requestedBy,
      format: "csv",
      status: "completed",
      rowCount: 42,
      byteSize: 1337,
      errorCode: null,
      errorMessage: null,
      idempotencyKey: null,
      createdAt: "2026-12-01T10:00:00.000Z",
      startedAt: "2026-12-01T10:00:01.000Z",
      completedAt: "2026-12-01T10:00:05.000Z",
    });
  });

  it("a non-uuid id answers canon VALIDATION_FAILED before any service call", async () => {
    let called = false;
    const controller = controllerWith({
      reports: {
        getExecution: async () => {
          called = true;
          return EXECUTION_ROW;
        },
      },
    });
    await expect(
      controller.getExecution(principal(), "not-a-uuid", req()),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "VALIDATION_FAILED" }),
    });
    expect(called).toBe(false);
  });

  it("query emits §15.2's shape exactly — nextCursor null when exhausted", async () => {
    const table = {
      columns: [{ key: "employeeNumber", label: "Employee #", type: "text" }],
      rows: [{ id: randomUUID(), cells: { employeeNumber: "E-001" } }],
      nextCursor: undefined,
      governor: { rowLimit: 500, timedOut: false },
      executionId: randomUUID(),
    };
    const controller = controllerWith({
      reports: { executeTable: async () => table },
    });
    const res = await controller.queryDefinition(
      principal(),
      randomUUID(),
      {},
      req(),
    );
    expect(res.data).toEqual({
      columns: table.columns,
      rows: table.rows,
      nextCursor: null,
      governor: { rowLimit: 500, timedOut: false },
    });
    expect(res.data).not.toHaveProperty("executionId");
  });

  it("query rejects filter/value override keys — pagination only", async () => {
    let called = false;
    const controller = controllerWith({
      reports: {
        executeTable: async () => {
          called = true;
          return {};
        },
      },
    });
    await expect(
      controller.queryDefinition(
        principal(),
        randomUUID(),
        { filters: [{ key: "lastName", op: "eq", value: "x" }] },
        req(),
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "VALIDATION_FAILED" }),
    });
    expect(called).toBe(false);
  });

  it("export mint passes the normalized idempotency key through", async () => {
    let received: string | undefined = "<unset>";
    const controller = controllerWith({
      reports: {
        requestExport: async (
          _principal: unknown,
          _id: unknown,
          key?: string,
        ) => {
          received = key;
          return EXECUTION_ROW;
        },
      },
    });
    const request = req();
    (request as unknown as { headers: Record<string, string> }).headers = {};
    await controller.exportExecution(
      principal(),
      randomUUID(),
      "first-mint-key",
      request,
    );
    expect(received).toBe("first-mint-key");
    await controller.exportExecution(principal(), randomUUID(), "  ", request);
    expect(received).toBeUndefined();
  });

  it("download issuance returns the signed url payload verbatim", async () => {
    const controller = controllerWith({
      reports: {
        issueDownload: async () => ({
          url: "/files/abc/content?token=xyz",
          expiresIn: 60,
        }),
      },
    });
    const res = await controller.downloadExecution(
      principal(),
      randomUUID(),
      req(),
    );
    expect(res.data).toEqual({
      url: "/files/abc/content?token=xyz",
      expiresIn: 60,
    });
  });

  it("service errors propagate verbatim — the controller never wraps", async () => {
    const failure = new Error("boom");
    const controller = controllerWith({
      reports: {
        cancelExecution: async () => {
          throw failure;
        },
      },
    });
    await expect(
      controller.cancelExecution(principal(), randomUUID(), req()),
    ).rejects.toBe(failure);
  });
});

describe("executionWire", () => {
  it("serializes nullable lifecycle timestamps as null", () => {
    expect(
      executionWire({ ...EXECUTION_ROW, startedAt: null, completedAt: null }),
    ).toMatchObject({ startedAt: null, completedAt: null });
  });
});
