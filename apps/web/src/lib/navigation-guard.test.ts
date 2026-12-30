import { describe, expect, it } from "vitest";

import {
  anyNavigationGuardDirty,
  bottomNavigationGuard,
  guardedLeave,
  registerNavigationGuard,
  type NavigationGuardEntry,
} from "./navigation-guard";

/**
 * Leave-guard registry tests: `guardedLeave` either runs the leave
 * itself or hands it to the topmost registered DIRTY guard — which
 * defers it to the unsaved-changes dialog. The registry is
 * deliberately dumb about routes: "is this actually a leave?" is the
 * caller's job (the react-router binding skips same-path
 * destinations).
 *
 * The registry is a dirty-aware stack because dirty editors nest in
 * real compositions (menu builder: hierarchy panel under the
 * always-mounted item sheet; account security: every attribute sheet
 * mounted at once) — a clean nested editor must never shadow the
 * dirty surface beneath it.
 */
describe("navigationGuard", () => {
  const entry = (
    isDirty: () => boolean,
    consult: (leave: () => void) => void,
  ): NavigationGuardEntry => ({ isDirty, consult });

  it("runs the leave immediately when no guard is registered", () => {
    let ran = false;
    guardedLeave(() => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it("hands the leave to the registered dirty guard instead of running it", () => {
    let deferred: (() => void) | undefined;
    const unregister = registerNavigationGuard(
      entry(
        () => true,
        (leave) => {
          deferred = leave;
        },
      ),
    );

    let ran = false;
    guardedLeave(() => {
      ran = true;
    });
    expect(ran).toBe(false);

    // The deferred action still runs verbatim when the screen
    // resolves its dialog (Discard path).
    deferred?.();
    expect(ran).toBe(true);
    unregister();
  });

  it("skips a clean registration — the consult runs directly", () => {
    const unregister = registerNavigationGuard(
      entry(
        () => false,
        () => {
          throw new Error("clean guard must never be consulted");
        },
      ),
    );

    let ran = false;
    guardedLeave(() => {
      ran = true;
    });
    expect(ran).toBe(true);
    unregister();
  });

  it("a clean nested editor does not shadow the dirty surface beneath it", () => {
    let consulted = "";
    const unregisters = [
      // Bottom: the page-level editor — dirty.
      registerNavigationGuard(
        entry(
          () => true,
          () => {
            consulted = "page";
          },
        ),
      ),
      // Top: a sheet mounted over it — clean.
      registerNavigationGuard(
        entry(
          () => false,
          () => {
            consulted = "sheet";
          },
        ),
      ),
    ];

    guardedLeave(() => undefined);
    expect(consulted).toBe("page");
    for (const unregister of unregisters) unregister();
  });

  it("the topmost DIRTY entry wins when several are dirty", () => {
    let consulted = "";
    const unregisters = [
      registerNavigationGuard(
        entry(
          () => true,
          () => {
            consulted = "bottom";
          },
        ),
      ),
      registerNavigationGuard(
        entry(
          () => true,
          () => {
            consulted = "top";
          },
        ),
      ),
    ];

    guardedLeave(() => undefined);
    expect(consulted).toBe("top");
    for (const unregister of unregisters) unregister();
  });

  it("unregistration splices only its own entry — coverage beneath survives", () => {
    let consulted = "";
    const unregisterBottom = registerNavigationGuard(
      entry(
        () => true,
        () => {
          consulted = "bottom";
        },
      ),
    );
    const unregisterTop = registerNavigationGuard(
      entry(
        () => true,
        () => {
          consulted = "top";
        },
      ),
    );

    // The nested editor closes: its entry goes, the page's stays.
    unregisterTop();
    guardedLeave(() => undefined);
    expect(consulted).toBe("bottom");
    unregisterBottom();

    // Everything unregistered — the consult runs directly again.
    let ran = false;
    guardedLeave(() => {
      ran = true;
    });
    expect(ran).toBe(true);
  });

  it("anyNavigationGuardDirty reflects the dirty union across entries", () => {
    expect(anyNavigationGuardDirty()).toBe(false);
    let sheetDirty = false;
    const unregister = registerNavigationGuard(
      entry(
        () => sheetDirty,
        () => undefined,
      ),
    );
    expect(anyNavigationGuardDirty()).toBe(false);
    sheetDirty = true;
    expect(anyNavigationGuardDirty()).toBe(true);
    unregister();
    expect(anyNavigationGuardDirty()).toBe(false);
  });

  it("bottomNavigationGuard tracks the first live registration", () => {
    expect(bottomNavigationGuard()).toBeUndefined();
    const first = entry(
      () => false,
      () => undefined,
    );
    const second = entry(
      () => false,
      () => undefined,
    );
    const unregisterFirst = registerNavigationGuard(first);
    const unregisterSecond = registerNavigationGuard(second);
    expect(bottomNavigationGuard()).toBe(first);

    // Ownership transfers in order when the bottom editor unmounts.
    unregisterFirst();
    expect(bottomNavigationGuard()).toBe(second);
    unregisterSecond();
    expect(bottomNavigationGuard()).toBeUndefined();
  });
});
