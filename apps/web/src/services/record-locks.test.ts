import { afterEach, describe, expect, it, vi } from "vitest";

import { lockedBy, recordLocksApi } from "./record-locks";

const RECORD = { recordType: "module.thing", recordId: "r-1" };
const LOCK = {
  id: "lock-1",
  ...RECORD,
  holder: { id: "u-2", name: "Dana" },
  lockedAt: "2026-03-04T09:30:00.000Z",
};

const answer = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

/** A fetch whose calls the test settles one by one. */
function pendingFetch() {
  const calls: {
    method: string;
    url: string;
    keepalive: boolean;
    settle: (response: Response) => void;
  }[] = [];
  vi.stubGlobal(
    "fetch",
    (url: string, init: RequestInit) =>
      new Promise<Response>((settle) => {
        calls.push({
          method: init.method ?? "GET",
          url,
          keepalive: init.keepalive === true,
          settle,
        });
      }),
  );
  return calls;
}
const settled = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => vi.unstubAllGlobals());

describe("record-lock client", () => {
  it("releases in a request that outlives the page, and a new take waits for it", async () => {
    const calls = pendingFetch();
    const released = recordLocksApi.release(RECORD);
    const taken = recordLocksApi.take(RECORD);
    await settled();
    expect(calls).toMatchObject([
      {
        method: "DELETE",
        url: "/api/record-locks/module.thing/r-1",
        keepalive: true,
      },
    ]);

    calls[0]!.settle(answer(200, { data: { released: true } }));
    await released;
    await settled();
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "/api/record-locks",
    });
    calls[1]!.settle(answer(201, { data: LOCK }));
    expect(await taken).toEqual(LOCK);
  });

  it("takes even when the previous release failed", async () => {
    const calls = pendingFetch();
    const released = recordLocksApi.release(RECORD).catch(() => "failed");
    const taken = recordLocksApi.take(RECORD);
    calls[0]!.settle(
      answer(500, { error: { code: "INTERNAL_ERROR", message: "no" } }),
    );
    expect(await released).toBe("failed");
    await settled();
    calls[1]!.settle(answer(201, { data: LOCK }));
    expect(await taken).toEqual(LOCK);
  });

  it("reads the holder from a 409 and treats an already released lock as unlocked", async () => {
    const calls = pendingFetch();
    const refused = recordLocksApi
      .take(RECORD)
      .catch((error: unknown) => error);
    await settled();
    calls[0]!.settle(
      answer(409, {
        error: {
          code: "RECORD_LOCKED",
          message: "locked",
          details: { lock: LOCK },
        },
      }),
    );
    expect(lockedBy(await refused)).toEqual(LOCK);
    expect(lockedBy(new Error("other"))).toBeUndefined();

    const unlocked = recordLocksApi.forceUnlock("lock-1");
    calls[1]!.settle(
      answer(404, { error: { code: "NOT_FOUND", message: "gone" } }),
    );
    await expect(unlocked).resolves.toBeUndefined();
  });
});
