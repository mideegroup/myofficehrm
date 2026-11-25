import { afterEach, describe, expect, it } from "vitest";

import { guardedLeave, setNavigationGuard } from "./navigation-guard";

/**
 * Leave-guard registry tests (P2-T3): `guardedLeave` either runs the
 * leave itself or hands it to the screen's registered dirty-form
 * guard — which defers it to the unsaved-changes dialog. The registry
 * is deliberately dumb about routes: "is this actually a leave?" is
 * the caller's job (the react-router binding skips same-path
 * destinations).
 */
describe("navigationGuard", () => {
  afterEach(() => {
    setNavigationGuard(null);
  });

  it("runs the leave immediately when no guard is registered", () => {
    let ran = false;
    guardedLeave(() => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it("hands the leave to the registered guard instead of running it", () => {
    let deferred: (() => void) | undefined;
    setNavigationGuard((leave) => {
      deferred = leave;
    });

    let ran = false;
    guardedLeave(() => {
      ran = true;
    });
    expect(ran).toBe(false);

    // The deferred action still runs verbatim when the screen
    // resolves its dialog (Discard path).
    deferred?.();
    expect(ran).toBe(true);
  });

  it("clears on unregistration — the next consult runs directly", () => {
    setNavigationGuard(() => {
      throw new Error("stale guard fired");
    });
    setNavigationGuard(null);

    let ran = false;
    guardedLeave(() => {
      ran = true;
    });
    expect(ran).toBe(true);
  });
});
