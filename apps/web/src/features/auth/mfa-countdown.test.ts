import { describe, expect, it } from "vitest";

import { mfaSecondsLeft } from "./mfa-countdown";

describe("mfaSecondsLeft", () => {
  it("reports whole seconds remaining, rounding sub-seconds up", () => {
    expect(mfaSecondsLeft(60_000, 0)).toBe(60);
    expect(mfaSecondsLeft(60_001, 0)).toBe(61);
    expect(mfaSecondsLeft(59_999, 0)).toBe(60);
  });

  it("returns <= 0 at and past the deadline — the suspended-tab case", () => {
    expect(mfaSecondsLeft(60_000, 60_000)).toBe(0);
    // A backgrounded tab resumes minutes later: the first tick after
    // resume must report the credential dead — never a stale
    // remainder the old decrement counter would show.
    expect(mfaSecondsLeft(60_000, 5 * 60_000)).toBe(-240);
  });

  it("collapses any suspension gap into one computation", () => {
    // Two ticks never see different answers for the same instant —
    // the drift bug was the counter's memory of pre-suspension ticks.
    expect(mfaSecondsLeft(60_000, 59_500)).toBe(1);
    expect(mfaSecondsLeft(60_000, 59_500)).toBe(1);
  });
});
