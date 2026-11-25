import { UnsavedChangesDialog } from "@myofficehrm/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { setNavigationGuard } from "../lib/navigation-guard";

/**
 * The screen-side half of the leave guard (P2-T3): a dirty form calls
 * this with its dirty flag and renders the returned element once —
 * while mounted, every `guardedLeave` consult lands here and shows the
 * canonical `UnsavedChangesDialog` instead of leaving.
 *
 * Semantics identical to the prototype: registration is screen-scoped
 * (cleared on unmount), the guard defers the leave to `pendingLeave`,
 * "Discard" runs it, "Keep editing" (or Esc/overlay) drops it.
 */
export function useUnsavedChangesGuard(dirty: boolean): ReactNode {
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null);

  useEffect(() => {
    setNavigationGuard((leave) => {
      if (dirtyRef.current) setPendingLeave(() => leave);
      else leave();
    });
    return () => setNavigationGuard(null);
  }, []);

  return (
    <UnsavedChangesDialog
      open={pendingLeave !== null}
      onDiscard={() => {
        const leave = pendingLeave;
        setPendingLeave(null);
        leave?.();
      }}
      onCancel={() => setPendingLeave(null)}
    />
  );
}
