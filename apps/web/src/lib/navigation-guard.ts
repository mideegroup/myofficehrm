/** Global leave-guard for dirty forms (P2-T3 — the `navigationGuard`
 *  port; the pure dialog lives in `@myofficehrm/ui`, the binding here
 *  is router-bound by purpose so it stays app-side).
 *
 *  A screen with unsaved changes registers a guard via
 *  `setNavigationGuard`; any navigation that would unmount it (command
 *  palette, sidebar links, module rail, the mobile section select)
 *  routes through `guardedLeave`, which defers the action to the
 *  screen's own unsaved-changes dialog instead of bypassing it.
 *
 *  This stays a CONSULTATIVE pattern even though the app mounts a data
 *  router (`useBlocker` exists): a hard blocker would also intercept
 *  navigations the app did not initiate — most importantly the
 *  `RequireAuth` → `/login` redirect when the session credential dies
 *  mid-edit. Trapping a user on a dirty form whose session can no
 *  longer save anything is worse than losing the edit; consultative
 *  guards cover exactly the leave paths the app controls. */
let guard: ((leave: () => void) => void) | null = null;

export function setNavigationGuard(g: typeof guard) {
  guard = g;
}

/** Run `leave` immediately, or hand it to the registered dirty-form
 *  guard. */
export function guardedLeave(leave: () => void) {
  if (guard) guard(leave);
  else leave();
}
