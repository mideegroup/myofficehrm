import { describe, expect, it } from "vitest";

import {
  concurrentModificationCode,
  isConcurrentModificationCode,
  isConcurrentModificationError,
  type ConcurrentModificationError,
} from "./concurrency.js";

describe("02 §10.1 conflict codes", () => {
  it("builds <DOMAIN>_CONCURRENT_MODIFICATION from the domain prefix", () => {
    expect(concurrentModificationCode("STUDIO_MENU")).toBe(
      "STUDIO_MENU_CONCURRENT_MODIFICATION",
    );
  });

  it("recognizes any domain's conflict code, never a bare suffix", () => {
    expect(
      isConcurrentModificationCode("EMPLOYEE_CONCURRENT_MODIFICATION"),
    ).toBe(true);
    expect(isConcurrentModificationCode("_CONCURRENT_MODIFICATION")).toBe(
      false,
    );
    expect(isConcurrentModificationCode("EMPLOYEE_NUMBER_TAKEN")).toBe(false);
  });
});

describe("isConcurrentModificationError", () => {
  const body: ConcurrentModificationError<{ id: string; rowversion: number }> =
    {
      error: {
        code: "STUDIO_MENU_CONCURRENT_MODIFICATION",
        message: "Menu was modified by another user",
        requestId: "req-1",
      },
      current: { id: "m1", rowversion: 4 },
    };

  it("accepts the 409 body after a JSON round trip", () => {
    expect(
      isConcurrentModificationError(JSON.parse(JSON.stringify(body))),
    ).toBe(true);
  });

  it("accepts the bare conflict a write-only caller receives", () => {
    /* `current` embeds only when the caller is read-authorized — the
     * conflict without it is still the contract's 409 shape. */
    expect(isConcurrentModificationError({ error: body.error })).toBe(true);
  });

  it("rejects other 409 codes and non-objects", () => {
    expect(
      isConcurrentModificationError({
        error: { ...body.error, code: "STUDIO_MENU_NAME_IN_USE" },
        current: body.current,
      }),
    ).toBe(false);
    expect(isConcurrentModificationError(null)).toBe(false);
  });
});
