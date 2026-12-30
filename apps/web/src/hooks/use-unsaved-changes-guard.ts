import { useLayoutEffect } from "react";

import { registerUnsavedChanges } from "../lib/navigation-guard";

/**
 * Reports an editor's unsaved changes to the platform navigation guard
 * (spec 18 §8). That is all a screen does: `NavigationGuardHost` owns the
 * dialog, browser Back/Forward and the tab-close warning.
 *
 * An editor that stays mounted while closed (a sheet) must pass
 * `open && dirty` — nobody can save or discard what they cannot see.
 *
 * A layout effect, so the report lands in the same commit that made the
 * editor dirty or clean.
 */
export function useUnsavedChangesGuard(dirty: boolean): void {
  useLayoutEffect(
    () => (dirty ? registerUnsavedChanges() : undefined),
    [dirty],
  );
}
