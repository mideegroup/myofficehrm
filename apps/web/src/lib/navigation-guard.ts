/** Global leave-guard for dirty forms (P2-T3 — the `navigationGuard`
 *  port; the pure dialog lives in `@myofficehrm/ui`, the binding here
 *  is router-bound by purpose so it stays app-side).
 *
 *  A screen with unsaved changes registers a guard entry through
 *  `registerNavigationGuard`; any navigation that would unmount it
 *  (command palette, sidebar links, module rail, the mobile section
 *  select) routes through `guardedLeave`, which defers the action to
 *  the screen's own unsaved-changes dialog instead of bypassing it.
 *
 *  This stays a CONSULTATIVE pattern for app-initiated navigation even
 *  though the app mounts a data router (`useBlocker` exists): a
 *  blanket hard blocker would also intercept navigations the app did
 *  not initiate — most importantly the `RequireAuth` → `/login`
 *  redirect when the session credential dies mid-edit. Trapping a user
 *  on a dirty form whose session can no longer save anything is worse
 *  than losing the edit; consultative guards cover exactly the leave
 *  paths the app controls.
 *
 *  The one navigation class no click handler can consult on — the
 *  browser's own Back/Forward buttons, same-document POP transitions —
 *  is covered separately by the POP-scoped hard blocker inside
 *  `useUnsavedChangesGuard`. POP-only blocking preserves every
 *  exception above: auth redirects and the sheet→page edit handoff are
 *  REPLACE/PUSH navigations, which the blocker never intercepts.
 *
 *  The registry is a dirty-aware STACK, not a single slot: dirty
 *  editors nest in real compositions (the studio menu builder keeps
 *  its hierarchy panel mounted underneath the always-mounted item
 *  sheet; the account-security page mounts every attribute sheet at
 *  once). `guardedLeave` consults the topmost DIRTY entry — clean
 *  entries are skipped so a nested-but-clean editor never shadows the
 *  dirty surface underneath it, and whichever entry prompts, the
 *  outcome is identical: one canonical dialog, Discard runs the
 *  leave. Unregistration splices the entry out, so a closing sheet
 *  restores the guard coverage of the surface beneath it. */

export type NavigationGuardEntry = {
  /** Read at consult/transition time — the entry is consulted only
   *  while the editor it belongs to is dirty. */
  isDirty: () => boolean;
  /** The screen-side prompt: defer `leave` into the editor's
   *  unsaved-changes dialog. Only ever invoked while dirty. */
  consult: (leave: () => void) => void;
};

const stack: NavigationGuardEntry[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Push a guard entry; the returned function splices exactly that
 *  entry back out (never a blanket clear — a nested editor closing
 *  must not strip the coverage of the surface beneath it). */
export function registerNavigationGuard(
  entry: NavigationGuardEntry,
): () => void {
  stack.push(entry);
  emit();
  return () => {
    const index = stack.indexOf(entry);
    if (index >= 0) stack.splice(index, 1);
    emit();
  };
}

/** Structural subscription for the blocker-ownership snapshot in
 *  `useUnsavedChangesGuard` — fires only when entries register or
 *  unregister, never on dirty-flag churn. */
export function subscribeNavigationGuards(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The bottom live entry — first registered among the currently
 *  mounted editors. Identity-stable across dirty churn, so the hook
 *  can key the single data-router blocker ownership on it. */
export function bottomNavigationGuard(): NavigationGuardEntry | undefined {
  return stack[0];
}

/** True while any registered editor is dirty — the POP blocker's
 *  global consult, so coverage never depends on which mounted hook
 *  instance happens to own the one blocker the data router supports. */
export function anyNavigationGuardDirty(): boolean {
  return stack.some((entry) => entry.isDirty());
}

/** Run `leave` immediately, or hand it to the topmost registered
 *  dirty-form guard. Clean entries are skipped — a nested-but-clean
 *  editor must not shadow the dirty surface beneath it. */
export function guardedLeave(leave: () => void) {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    const entry = stack[index];
    if (entry !== undefined && entry.isDirty()) {
      entry.consult(leave);
      return;
    }
  }
  leave();
}
