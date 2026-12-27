import { afterEach, describe, expect, it, vi } from "vitest";

import {
  beforeSessionExit,
  EXIT_GRACE_MS,
  onBeforeSessionExit,
} from "./session-exit";

afterEach(() => vi.useRealTimers());

describe("session exit", () => {
  it("waits for every cleanup, and a failing one does not stop the exit", async () => {
    let finish!: () => void;
    const slow = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const offSlow = onBeforeSessionExit(slow);
    const offFailing = onBeforeSessionExit(() => {
      throw new Error("offline");
    });
    let exited = false;
    const exit = beforeSessionExit().then(() => {
      exited = true;
    });
    await new Promise((resolve) => setTimeout(resolve));
    expect(slow).toHaveBeenCalledTimes(1);
    expect(exited).toBe(false);
    finish();
    await exit;

    offSlow();
    offFailing();
    await beforeSessionExit();
    expect(slow).toHaveBeenCalledTimes(1);
  });

  it("gives up on a cleanup that never settles", async () => {
    vi.useFakeTimers();
    const off = onBeforeSessionExit(() => new Promise(() => undefined));
    let exited = false;
    const exit = beforeSessionExit().then(() => {
      exited = true;
    });
    await vi.advanceTimersByTimeAsync(EXIT_GRACE_MS - 1);
    expect(exited).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await exit;
    off();
  });
});
