import type { ArgumentsHost } from "@nestjs/common";
import { HttpException, HttpStatus } from "@nestjs/common";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";

import { CanonExceptionFilter } from "./canon-exception.filter.js";
import {
  assertExpectedRowversion,
  ConcurrentModificationException,
  resolvePreconditionedUpdate,
} from "./concurrent-modification.js";

/**
 * `02` §10.1 error mapping: a conflict exits `409
 * <DOMAIN>_CONCURRENT_MODIFICATION` with `{ error, current }`, `current`
 * produced by the endpoint's read serializer — never the raw row — and
 * a missing row stays the domain's 404.
 */

interface Row {
  id: string;
  name: string;
  rowversion: number;
  tenantId: string;
}

const ROW: Row = { id: "m1", name: "Theirs", rowversion: 7, tenantId: "t1" };

/** The endpoint's normal read projection — drops `tenantId`. */
const serialize = (row: Row) => ({
  id: row.id,
  name: row.name,
  rowversion: row.rowversion,
});

const notFound = () =>
  new HttpException(
    { code: "NOT_FOUND", message: "Menu not found" },
    HttpStatus.NOT_FOUND,
  );

const context = {
  domain: "STUDIO_MENU",
  serialize,
  notFound,
  embedCurrent: true,
};

function fakeHost(request: Partial<Request>, response: Partial<Response>) {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
      getNext: () => undefined,
    }),
  } as ArgumentsHost;
}

function fakeResponse() {
  return {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response & {
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  };
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

describe("CanonExceptionFilter — 409 conflict body", () => {
  it("emits { error, current } with the domain conflict code", () => {
    const filter = new CanonExceptionFilter();
    const request = { requestId: "req-9", get: vi.fn() } as unknown as Request;
    const response = fakeResponse();

    filter.catch(
      new ConcurrentModificationException("STUDIO_MENU", serialize(ROW)),
      fakeHost(request, response),
    );

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith({
      error: {
        code: "STUDIO_MENU_CONCURRENT_MODIFICATION",
        message: "The record was modified by another user since it was loaded",
        requestId: "req-9",
      },
      current: { id: "m1", name: "Theirs", rowversion: 7 },
    });
  });

  it("a write-only caller's conflict emits NO `current` key", () => {
    /* CWE-862 — the bare conflict is still the 409 with the domain code;
     * the read projection never leaves the process for a caller who
     * lacks the endpoint's read authorization. */
    const filter = new CanonExceptionFilter();
    const request = { requestId: "req-11", get: vi.fn() } as unknown as Request;
    const response = fakeResponse();

    filter.catch(
      new ConcurrentModificationException("STUDIO_MENU", undefined),
      fakeHost(request, response),
    );

    expect(response.status).toHaveBeenCalledWith(409);
    const body = response.json.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(body).not.toHaveProperty("current");
    expect(body).toMatchObject({
      error: { code: "STUDIO_MENU_CONCURRENT_MODIFICATION" },
    });
  });

  it("other 409s keep the plain envelope (no `current` key)", () => {
    const filter = new CanonExceptionFilter();
    const request = { requestId: "req-10", get: vi.fn() } as unknown as Request;
    const response = fakeResponse();

    filter.catch(
      new HttpException(
        { code: "STUDIO_MENU_NAME_IN_USE", message: "taken" },
        HttpStatus.CONFLICT,
      ),
      fakeHost(request, response),
    );

    const body = response.json.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(body).not.toHaveProperty("current");
  });
});

describe("resolvePreconditionedUpdate", () => {
  it("updated → returns the row", async () => {
    await expect(
      resolvePreconditionedUpdate({ outcome: "updated", row: ROW }, context),
    ).resolves.toBe(ROW);
  });

  it("notFound → the domain's 404, never a 409", async () => {
    const error = (await caught(
      resolvePreconditionedUpdate({ outcome: "notFound" }, context),
    )) as HttpException;
    expect(error).not.toBeInstanceOf(ConcurrentModificationException);
    expect(error.getStatus()).toBe(404);
  });

  it("conflict → 409 whose `current` is the read projection", async () => {
    const error = await caught(
      resolvePreconditionedUpdate(
        { outcome: "conflict", current: ROW },
        context,
      ),
    );
    expect(error).toBeInstanceOf(ConcurrentModificationException);
    const conflict = error as ConcurrentModificationException;
    expect(conflict.getStatus()).toBe(409);
    expect(conflict.code).toBe("STUDIO_MENU_CONCURRENT_MODIFICATION");
    expect(conflict.current).toEqual(serialize(ROW));
    expect(conflict.current).not.toHaveProperty("tenantId");
  });

  it("awaits an async serializer", async () => {
    const error = (await caught(
      resolvePreconditionedUpdate(
        { outcome: "conflict", current: ROW },
        {
          ...context,
          serialize: async (row: Row) => ({
            ...serialize(row),
            updatedBy: { id: "u2", name: "Dana" },
          }),
        },
      ),
    )) as ConcurrentModificationException;
    expect(error.current).toMatchObject({ updatedBy: { name: "Dana" } });
  });
});

describe("assertExpectedRowversion", () => {
  it("passes when the token matches or the precondition is absent", async () => {
    await expect(
      assertExpectedRowversion(ROW, 7, context),
    ).resolves.toBeUndefined();
    await expect(
      assertExpectedRowversion(ROW, undefined, context),
    ).resolves.toBeUndefined();
  });

  it("a stale token rejects with the 409 + projected current", async () => {
    const error = (await caught(
      assertExpectedRowversion(ROW, 6, context),
    )) as ConcurrentModificationException;
    expect(error).toBeInstanceOf(ConcurrentModificationException);
    expect(error.current).toEqual(serialize(ROW));
  });

  it("embedCurrent false skips the serializer and carries no projection", async () => {
    const serializeSpy = vi.fn(serialize);
    const error = (await caught(
      assertExpectedRowversion(ROW, 6, {
        ...context,
        embedCurrent: false,
        serialize: serializeSpy,
      }),
    )) as ConcurrentModificationException;
    expect(error).toBeInstanceOf(ConcurrentModificationException);
    expect(error.code).toBe("STUDIO_MENU_CONCURRENT_MODIFICATION");
    expect(error.current).toBeUndefined();
    expect(serializeSpy).not.toHaveBeenCalled();
  });
});
