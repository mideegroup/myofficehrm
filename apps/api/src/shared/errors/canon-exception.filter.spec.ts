import type { ArgumentsHost } from "@nestjs/common";
import { HttpException, NotFoundException } from "@nestjs/common";
import type { Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";

import { CanonExceptionFilter } from "./canon-exception.filter.js";

function fakeHost(
  request: Partial<Request>,
  response: Partial<Response>,
): ArgumentsHost {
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
    setHeader: ReturnType<typeof vi.fn>;
    status: ReturnType<typeof vi.fn>;
    json: ReturnType<typeof vi.fn>;
  };
}

describe("CanonExceptionFilter (spec 13 §5)", () => {
  it("produces the canon error envelope for an HttpException", () => {
    const filter = new CanonExceptionFilter();
    const request = { requestId: "req-1", get: vi.fn() } as unknown as Request;
    const response = fakeResponse();

    filter.catch(new NotFoundException(), fakeHost(request, response));

    expect(response.status).toHaveBeenCalledWith(404);
    expect(response.json).toHaveBeenCalledWith({
      error: {
        code: "NOT_FOUND",
        message: "Not Found",
        requestId: "req-1",
      },
    });
    expect(response.setHeader).toHaveBeenCalledWith("X-Request-Id", "req-1");
  });

  it("masks non-HTTP errors as INTERNAL_ERROR and still sets the header", () => {
    const filter = new CanonExceptionFilter();
    const request = { get: vi.fn(() => "inbound-id") } as unknown as Request;
    const response = fakeResponse();

    filter.catch(
      new Error("db connection leaked details"),
      fakeHost(request, response),
    );

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      error: {
        code: "INTERNAL_ERROR",
        message: "Internal server error",
        requestId: "inbound-id",
      },
    });
  });

  it("keeps validation arrays in details with a stable message", () => {
    const filter = new CanonExceptionFilter();
    const request = { requestId: "req-3", get: vi.fn() } as unknown as Request;
    const response = fakeResponse();
    const exception = new HttpException(
      {
        message: ["name is required", "age must be a number"],
        statusCode: 422,
      },
      422,
    );

    filter.catch(exception, fakeHost(request, response));

    expect(response.json).toHaveBeenCalledWith({
      error: {
        code: "UNPROCESSABLE_ENTITY",
        message: "Request validation failed",
        details: ["name is required", "age must be a number"],
        requestId: "req-3",
      },
    });
  });
});
