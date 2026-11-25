import { useLayoutEffect } from "react";

/**
 * Pin the page to light while mounted (P2-T2 port of the prototype's
 * `usePinLight`) — auth surfaces (/login, /forgot-password,
 * /reset-password) are always light: the brand panel is a dark
 * marketing surface and the form side a light task surface, in every
 * scheme.
 *
 * Done at document level, not a scoped `.light` class: the `.dark`
 * block rewrites the raw accent ramps on <html>, so a subtree cannot
 * recover light values by re-mapping roles.
 *
 * The prototype dispatched a `moh:theme-restored` event on unmount to
 * resync its ThemeToggle (which snapshots the class during render);
 * the app's `useDarkMode` resolves from localStorage/system — never
 * the DOM class — and no toggle mounts on a pinned page, so there is
 * nothing to resync.
 */
export function usePinLight() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const wasDark = root.classList.contains("dark");
    root.classList.remove("dark");
    return () => {
      if (wasDark) root.classList.add("dark");
    };
  }, []);
}
