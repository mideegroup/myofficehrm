import type { Request } from "express";
import { describe, expect, it } from "vitest";

import { resolveRequestId } from "./request-id.interceptor.js";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function requestWithHeader(value: string | undefined): Request {
  return { get: () => value } as unknown as Request;
}

describe("resolveRequestId", () => {
  it("echoes a valid inbound X-Request-Id", () => {
    expect(resolveRequestId(requestWithHeader("corr-Id_42"))).toBe(
      "corr-Id_42",
    );
  });

  it("mints an id when the header is absent", () => {
    expect(resolveRequestId(requestWithHeader(undefined))).toMatch(
      UUID_PATTERN,
    );
  });

  it.each([
    "id with spaces",
    "id,with,commas", // repeated headers arrive comma-joined
    "id\r\nInjected: yes",
    "x".repeat(129),
    "",
  ])("mints an id instead of echoing unsafe value %j", (value) => {
    expect(resolveRequestId(requestWithHeader(value))).toMatch(UUID_PATTERN);
  });
});
