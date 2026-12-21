import { describe, expect, it } from "vitest";

import { ConcurrentModificationApiError } from "../../services/api";
import { viewWrite } from "./menu-concurrency";

/**
 * The DTO adapter's bare-conflict posture (`02` §10.1 v0.14): a 409
 * without `current` — the caller lost read authorization mid-session —
 * carries no DTO to project. The adapter must rethrow the original
 * error untouched so the controller's fallback surfaces the server's
 * conflict message, never a TypeError from reading the missing record.
 */

interface Dto {
  id: string;
  rowversion: number;
  name: string;
}

const view = (dto: Dto) => ({ ...dto, projected: true });

function conflict(
  current: Dto | undefined,
): ConcurrentModificationApiError<Dto> {
  return new ConcurrentModificationApiError({
    code: "STUDIO_MENU_CONCURRENT_MODIFICATION",
    message: "The record was modified by another user since it was loaded",
    status: 409,
    requestId: "req-x",
    current,
  });
}

describe("viewWrite — the write adapter's conflict projection", () => {
  it("projects the write result and a conflict's `current` through the view", async () => {
    const dto: Dto = { id: "m1", rowversion: 8, name: "Theirs" };
    await expect(viewWrite(Promise.resolve(dto), view)).resolves.toEqual({
      ...dto,
      projected: true,
    });

    const failure = await viewWrite(Promise.reject(conflict(dto)), view).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(failure).toBeInstanceOf(ConcurrentModificationApiError);
    expect((failure as ConcurrentModificationApiError).current).toEqual({
      ...dto,
      projected: true,
    });
  });

  it("a BARE conflict rethrows the ORIGINAL error — never a TypeError", async () => {
    const bare = conflict(undefined);
    const failure = await viewWrite(Promise.reject(bare), view).then(
      () => undefined,
      (e: unknown) => e,
    );
    /* Pre-fix this was `TypeError: Cannot read properties of undefined
     * (reading 'id')` — the error panel showed a JavaScript crash
     * instead of the stale-write message. */
    expect(failure).toBe(bare);
    expect((failure as Error).message).toBe(
      "The record was modified by another user since it was loaded",
    );
    expect(failure).not.toBeInstanceOf(TypeError);
  });

  it("a non-conflict failure passes through untouched", async () => {
    const boom = new Error("boom");
    const failure = await viewWrite(Promise.reject(boom), view).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(failure).toBe(boom);
  });
});
