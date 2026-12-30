/** The state behind the platform navigation guard (spec 18 §8): which
 *  editors hold unsaved changes, and the one prompt that asks about them.
 *
 *  Editors report through `useUnsavedChangesGuard`. `NavigationGuardHost`
 *  supplies the prompt and covers what no click handler can see: browser
 *  Back/Forward and closing the tab. Every navigation the app starts
 *  itself (sidebar, palette, module rail) goes through `guardedLeave`.
 *
 *  App-initiated navigation is consulted, never blocked: a blanket router
 *  block would also stop the `RequireAuth` → `/login` redirect when the
 *  session dies mid-edit, and trap the user on a form that can no longer
 *  save anything. */

type Prompt = (leave: () => void) => void;

const editors = new Set<symbol>();
const listeners = new Set<() => void>();
let prompt: Prompt | undefined;

function emit() {
  for (const listener of listeners) listener();
}

/** Marks one editor as holding unsaved changes until the returned function
 *  runs. Editors nest and sit side by side, so each counts on its own. */
export function registerUnsavedChanges(): () => void {
  const editor = Symbol("unsaved changes");
  editors.add(editor);
  emit();
  return () => {
    editors.delete(editor);
    emit();
  };
}

export function hasUnsavedChanges(): boolean {
  return editors.size > 0;
}

export function subscribeUnsavedChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The host's half: how to ask. Returns the disconnect function. */
export function connectNavigationPrompt(next: Prompt): () => void {
  prompt = next;
  return () => {
    if (prompt === next) prompt = undefined;
  };
}

/** Runs `leave` now, or — while anything is unsaved — once the user has
 *  chosen to discard it. */
export function guardedLeave(leave: () => void): void {
  if (prompt !== undefined && hasUnsavedChanges()) prompt(leave);
  else leave();
}
