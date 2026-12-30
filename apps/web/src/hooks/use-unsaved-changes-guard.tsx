import { UnsavedChangesDialog } from "@myofficehrm/ui";
import {
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  UNSAFE_DataRouterContext,
  useBlocker,
  type BlockerFunction,
} from "react-router";

import {
  anyNavigationGuardDirty,
  bottomNavigationGuard,
  registerNavigationGuard,
  subscribeNavigationGuards,
  type NavigationGuardEntry,
} from "../lib/navigation-guard";

/** A pending exit both guard halves funnel into: `leave` completes the
 *  navigation the user asked for, `stay` aborts it. For the consultative
 *  half `stay` is a noop — nothing has moved yet; for a blocked history
 *  POP it must release the blocker back to idle. */
type PendingExit = {
  leave: () => void;
  stay: () => void;
};

/** Hard POP blocker, mounted only inside a data router — and only in
 *  the ONE hook instance the registry elects, because the data router
 *  itself supports a single blocker at a time (a second registration
 *  both warns and shadows the first).
 *
 *  The consultative `guardedLeave` guard can only intercept navigations
 *  the app itself initiates — the browser's Back/Forward buttons perform
 *  same-document POP transitions no click handler ever sees, so a dirty
 *  editor was silently unmounted with its edits (spec 18 §5: route
 *  navigation MUST route through `UnsavedChangesDialog`). This child
 *  closes that hole with the data router's blocker, scoped to
 *  `historyAction === "POP"` only:
 *
 *  - PUSH/REPLACE are never blocked, so the exceptions documented in
 *    `navigation-guard.ts` survive unchanged — the `RequireAuth` →
 *    `/login` redirect of a dead session cannot trap the editor, the
 *    sheet→full-page edit handoff (a PUSH) stays free, and save-success
 *    redirects never double-prompt against the consultative dialog.
 *  - The dirty consult is GLOBAL (`anyNavigationGuardDirty`), not the
 *    owning instance's own flag: dirty editors nest (menu builder's
 *    panel under its item sheet, the account-security sheets side by
 *    side), and coverage must not depend on which mounted instance
 *    happens to hold the one blocker.
 *  - Outside a data router (tests rendering a bare `MemoryRouter`) the
 *    parent never mounts this child, because `useBlocker` hard-throws
 *    there — the hook degrades to the consultative-only behavior. */
function PopExitBlocker({
  onBlocked,
}: {
  onBlocked: (exit: PendingExit) => void;
}) {
  // Stable registration — the dirty consult reads the live registry at
  // transition time, so the blocker function never needs re-registering.
  const shouldBlock = useCallback<BlockerFunction>(
    ({ historyAction }) => historyAction === "POP" && anyNavigationGuardDirty(),
    [],
  );
  const blocker = useBlocker(shouldBlock);
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  useEffect(() => {
    if (blocker.state === "blocked") {
      const live = blockerRef.current;
      onBlocked({
        leave: () => live.proceed?.(),
        stay: () => live.reset?.(),
      });
    }
  }, [blocker.state, onBlocked]);
  return null;
}

/**
 * The screen-side half of the leave guard (P2-T3): a dirty form calls
 * this with its dirty flag and renders the returned element once —
 * while mounted, every `guardedLeave` consult for a dirty surface
 * lands in the canonical `UnsavedChangesDialog` instead of leaving,
 * and a dirty browser Back/Forward is intercepted the same way through
 * the data router's POP blocker.
 *
 * Semantics identical to the prototype: registration is screen-scoped
 * (spliced out on unmount), the guard defers the leave to a pending
 * exit, "Discard" runs it, "Keep editing" (or Esc/overlay) drops it.
 *
 * Instances compose: the registry walks top-down for the topmost
 * DIRTY entry, so nested editors (a sheet over its dirty page) never
 * shadow each other; the single blocker the data router supports is
 * owned by the bottom-most live registration and consults the global
 * dirty state, so exactly one blocker exists no matter how many
 * editors are mounted.
 *
 * Render the returned element unconditionally at the editor's root —
 * ownership of the shared blocker can land on any live instance, so
 * the dialog node must exist even when this editor is clean.
 */
export function useUnsavedChangesGuard(dirty: boolean): ReactNode {
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const [pendingExit, setPendingExit] = useState<PendingExit | null>(null);
  const inDataRouter = useContext(UNSAFE_DataRouterContext) !== null;

  // ConfirmDialog's confirm button fires `onConfirm` and then closes
  // the dialog — which re-fires `onCancel` through `onOpenChange` in
  // the same click. Every exit is therefore single-shot: whichever of
  // leave/stay runs first consumes it, so a blocked POP is never both
  // proceeded and reset. Stable identity — the blocker child keys its
  // effect on it.
  const arm = useCallback((exit: PendingExit) => {
    let spent = false;
    setPendingExit({
      leave: () => {
        if (spent) return;
        spent = true;
        exit.leave();
      },
      stay: () => {
        if (spent) return;
        spent = true;
        exit.stay();
      },
    });
  }, []);

  // Identity-stable registry entry: reads the dirty flag through the
  // ref at consult time, so it never needs re-registering. `arm` is
  // stable, so the closure never stales either.
  const entryRef = useRef<NavigationGuardEntry | null>(null);
  if (entryRef.current === null) {
    entryRef.current = {
      isDirty: () => dirtyRef.current,
      consult: (leave) => {
        if (dirtyRef.current) arm({ leave, stay: () => {} });
        else leave();
      },
    };
  }
  const entry = entryRef.current;

  useEffect(() => registerNavigationGuard(entry), [entry]);

  // The data router supports exactly one blocker — owned by the
  // bottom-most live registration (first mounted among the current
  // editors; ownership transfers on unmount through the registry
  // subscription). Every instance still consults the global dirty
  // state, so which instance owns it is invisible to behavior.
  const ownsBlocker = useSyncExternalStore(
    subscribeNavigationGuards,
    () => bottomNavigationGuard() === entry,
  );

  return (
    <>
      {inDataRouter && ownsBlocker ? <PopExitBlocker onBlocked={arm} /> : null}
      <UnsavedChangesDialog
        open={pendingExit !== null}
        onDiscard={() => {
          const exit = pendingExit;
          setPendingExit(null);
          exit?.leave();
        }}
        onCancel={() => {
          const exit = pendingExit;
          setPendingExit(null);
          exit?.stay();
        }}
      />
    </>
  );
}
