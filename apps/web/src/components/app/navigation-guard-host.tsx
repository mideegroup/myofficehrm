import { UnsavedChangesDialog } from "@myofficehrm/ui";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Outlet, useBlocker, type BlockerFunction } from "react-router";

import {
  connectNavigationPrompt,
  hasUnsavedChanges,
  subscribeUnsavedChanges,
} from "../../lib/navigation-guard";

/** An exit waiting for the user's answer. */
interface PendingExit {
  leave: () => void;
  stay: () => void;
}

/** Only POP: Back/Forward has no click handler to consult. PUSH and REPLACE
 *  stay free — auth redirects, the sheet → page edit handoff and post-save
 *  redirects are all one of those, and `guardedLeave` covers the rest. */
const blockUnsavedPop: BlockerFunction = ({ historyAction }) =>
  historyAction === "POP" && hasUnsavedChanges();

/**
 * The platform navigation guard (spec 18 §8), mounted once as the root
 * layout route so it covers every screen, including those outside
 * `AppShell`. It owns the unsaved-changes dialog, the router's only
 * blocker and the browser's tab-close warning; editors just report their
 * dirty state through `useUnsavedChangesGuard`.
 *
 * Closing a sheet is not navigation. A sheet that can close over another
 * dirty editor asks about its own edits itself.
 */
export function NavigationGuardHost() {
  const dirty = useSyncExternalStore(
    subscribeUnsavedChanges,
    hasUnsavedChanges,
  );
  const [asking, setAsking] = useState(false);
  const pending = useRef<PendingExit | null>(null);

  const ask = useCallback((exit: PendingExit) => {
    pending.current?.stay();
    pending.current = exit;
    setAsking(true);
  }, []);
  /** Consumes the exit, so it settles once: `ConfirmDialog` reports a
   *  confirm and then also closes, which reads as a cancel. */
  const settle = useCallback((answer: keyof PendingExit) => {
    const exit = pending.current;
    pending.current = null;
    setAsking(false);
    exit?.[answer]();
  }, []);

  useEffect(
    () => connectNavigationPrompt((leave) => ask({ leave, stay: () => {} })),
    [ask],
  );

  const blocker = useBlocker(blockUnsavedPop);
  const liveBlocker = useRef(blocker);
  liveBlocker.current = blocker;
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    ask({
      leave: () => liveBlocker.current.proceed?.(),
      stay: () => liveBlocker.current.reset?.(),
    });
  }, [blocker.state, ask]);

  useEffect(() => {
    if (!dirty) {
      /* The edits were saved or their screen is gone (a session that
       * ended): there is nothing left to ask about. */
      settle("stay");
      return;
    }
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, settle]);

  return (
    <>
      <Outlet />
      <UnsavedChangesDialog
        open={asking}
        onDiscard={() => settle("leave")}
        onCancel={() => settle("stay")}
      />
    </>
  );
}
